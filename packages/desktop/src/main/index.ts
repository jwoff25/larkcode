import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ChatGptAccount,
  defaultChatGptFile,
  defaultKeysFile,
  defaultPermissionsFile,
  defaultPreferencesFile,
  defaultTrustFile,
  killAllCommands,
  LarkCodeError,
  PreferenceStore,
  trustQuestion,
  UserKeyStore,
} from "@larkcode/core";
import { currentLanguage, LANGUAGE_NAMES, LANGUAGES, type Language, t } from "@larkcode/i18n";
import { type MenuCommand, type RpcServer, type RpcTransport, serveRpc } from "@larkcode/rpc";
import {
  app,
  BrowserWindow,
  dialog,
  session as electronSession,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  Notification,
  safeStorage,
  shell,
} from "electron";
import contextMenu from "electron-context-menu";
import electronUpdater from "electron-updater";
import { APP_ID } from "../build/builder-config.js";
import { RPC_CHANNEL } from "../shared/ipc.js";
import { ApiKeyStore, safeStorageCipher } from "./api-key-store.js";
import { sourceRunIconPath } from "./app-icon.js";
import { createAppLanguage } from "./app-language.js";
import { addLineOnce, appLocationProblem, cliBinDir, installCliLauncher, pathSetup } from "./cli-install.js";
import { contextMenuChoices } from "./context-menu.js";
import { createNotificationAccess, notificationSettingsUrl } from "./notification-access.js";
import { OpenProjects } from "./open-projects.js";
import { OpenWindowsStore } from "./open-windows-store.js";
import { createElectronPageRenderer } from "./page-renderer.js";
import { lazyNodePtySpawn } from "./pty-loader.js";
import { createReadyNotifier, type Notice } from "./ready-notice.js";
import { RecentProjectsStore } from "./recent-projects.js";
import { fileLog, watchRenderer } from "./renderer-watch.js";
import { isMacSignedBuild, startUpdates, updatePolicy } from "./updates.js";
import { isAppUrl, isExternalLink, isTrustedSender, secureWebPreferences } from "./window-security.js";
import { APP_NAME, createWindowSession } from "./window-session.js";

// Entry point of the Electron main process. Everything with logic lives in Electron-free modules next to this one;
// this file only wires them to windows, IPC and menus.

const PRELOAD_PATH = fileURLToPath(new URL("../preload/index.cjs", import.meta.url));
const RENDERER_FILE = fileURLToPath(new URL("../renderer/index.html", import.meta.url));
/** Set by electron-vite in development: the renderer's dev server. */
const DEV_SERVER_URL = process.env.ELECTRON_RENDERER_URL;
const APP_URL = DEV_SERVER_URL ?? new URL(`file://${RENDERER_FILE}`).href;
/** The lark icon when running from source, where Electron would otherwise show its own logo; packaged apps have it. */
const SOURCE_RUN_ICON = sourceRunIconPath(app.isPackaged, new URL(".", import.meta.url));

/** Each open window's connection, by its webContents id: where incoming IPC goes, and how to notify its page. */
const connections = new Map<number, { deliver: (message: unknown) => void; notify: RpcServer["notify"] }>();

app.setName(APP_NAME);
// Windows shows notifications only from an app it can identify; the installer's Start menu shortcut has the same id.
if (process.platform === "win32") app.setAppUserModelId(app.isPackaged ? APP_ID : process.execPath);
/** Shared by every window, so two windows never write the list at once or open the same project. */
const recents = new RecentProjectsStore(join(app.getPath("userData"), "recent-projects.json"), (problem) =>
  console.warn(problem),
);
/** The projects open at the last quit, opened again at launch. */
const openWindows = new OpenWindowsStore(join(app.getPath("userData"), "open-windows.json"), (problem) =>
  console.warn(`LarkCode: ${problem}`),
);
/**
 * Set once the app is quitting (or the last window closes where that quits), so the windows closing on the way out
 * don't empty the list of projects to open next time.
 */
let isOpenWindowsListFinal = false;
const openProjects = new OpenProjects((projectRoots) => {
  if (!isOpenWindowsListFinal) void openWindows.save(projectRoots);
});
/** API keys saved in the app, encrypted with the OS keychain; shared by every window. */
const apiKeys = new ApiKeyStore(
  join(app.getPath("userData"), "api-keys.json"),
  safeStorageCipher(safeStorage, process.platform),
  (problem) => console.warn(problem),
);
/** API keys saved from the command line with `larkcode keys set`, which the app uses too. */
const cliKeys = new UserKeyStore(defaultKeysFile(process.env));
/** The ChatGPT sign-in, in the user's LarkCode folder, which the CLI uses too. */
const chatGpt = new ChatGptAccount(defaultChatGptFile(process.env));
/** Opens UI chunks and linked design references in hidden windows for the design review; shared by every window. */
const pageRenderer = createElectronPageRenderer();
/** Starts the terminal panel's shells; node-pty loads with the first one. */
const spawnPty = lazyNodePtySpawn({
  platform: process.platform,
  arch: process.arch,
  onProblem: (problem) => console.warn(`LarkCode: ${problem}`),
});
/** The app's log (on macOS ~/Library/Logs/LarkCode/larkcode.log): window crashes and errors from its page. */
const appLog = fileLog(() => join(app.getPath("logs"), "larkcode.log"));
/** What the app's own text is in, in every window. */
const language = createAppLanguage({
  preferences: new PreferenceStore(defaultPreferencesFile(process.env)),
  // The language the user set for the computer; the app's own locale is one of those it is packaged with.
  locale: () => app.getPreferredSystemLanguages()[0] ?? app.getLocale(),
  onChange: (changed) => {
    setMenus();
    for (const { notify } of connections.values()) notify("app.languageChanged", changed);
  },
});
let checkForUpdates: () => Promise<void> = async () => {};
/** Set when the user quits, so a quit held up by a running step's question can carry on once they answer it. */
let isQuitting = false;
/** How long closing waits for a cancelled step to stop and save its work. */
const STOP_WAIT_MS = 5_000;

// Sandbox every renderer, including any Electron creates on its own, not only the windows created below. Skipped only
// when Chromium's sandbox is switched off on the command line (root in a Linux container), where it can't start.
if (!app.commandLine.hasSwitch("no-sandbox")) app.enableSandbox();

/**
 * One LarkCode instance per user: a second launch opens a new window in the first one instead, so two app processes
 * never open the same project (each would think it was the only one).
 */
const isFirstInstance = app.requestSingleInstanceLock();
if (!isFirstInstance) app.quit();

/** Shows why a project the user asked for didn't open in its new window. */
function showOpenFailure(projectRoot: string, message: string): void {
  dialog.showErrorBox(t`${projectRoot} couldn't be opened`, message);
}

const NOTIFICATIONS_TOLD_FILE = join(app.getPath("userData"), "told-notifications-off");
const NOTIFICATION_SETTINGS_URL = notificationSettingsUrl(process.platform, app.isPackaged);
/** Asks for permission to notify, and says so once when the OS refuses; shared by every window. */
const notificationAccess = createNotificationAccess({
  requestPermission: () => {
    if (process.platform !== "darwin") return;
    // Electron has macOS ask when it first uses the notification center, which listing the old ones does.
    Notification.getHistory().catch((err: unknown) => appLog.write(`couldn't ask to send notifications: ${err}`));
  },
  isAppFocused: () => BrowserWindow.getFocusedWindow() !== null,
  explain: () => void explainNotificationsOff(),
  wasTold: () => existsSync(NOTIFICATIONS_TOLD_FILE),
  markTold: () => {
    try {
      writeFileSync(NOTIFICATIONS_TOLD_FILE, "");
    } catch (err) {
      appLog.write(`couldn't save that notifications being off was mentioned: ${err}`);
    }
  },
});

/** The last test notification, held so it isn't garbage collected (and taken away) while on show. */
let dismissTestNotification = (): void => {};

/** Shows a message about notifications with a button for the OS's settings; resolves true for `action`, if given. */
async function showNotificationsMessage(message: string, detail: string, action?: string): Promise<boolean> {
  const settings = NOTIFICATION_SETTINGS_URL ? [t`Open System Settings`] : [];
  const buttons = [...(action ? [action] : []), ...settings, t`Close`];
  const { response } = await dialog.showMessageBox({
    type: "info",
    message,
    detail,
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
  });
  if (NOTIFICATION_SETTINGS_URL && buttons[response] === settings[0]) {
    await shell.openExternal(NOTIFICATION_SETTINGS_URL);
  }
  return action !== undefined && response === 0;
}

async function explainNotificationsOff(): Promise<void> {
  await showNotificationsMessage(
    t`Notifications are off for ${APP_NAME}`,
    t`${APP_NAME} couldn't tell you that a step was ready. Allow its notifications in the system settings to hear about it while you're in another app.`,
  );
}

/** Notifications…: sends a test, as the OS doesn't always say when the user has switched them off. */
async function openNotificationsHelp(): Promise<void> {
  const wantsTest = await showNotificationsMessage(
    t`Notifications`,
    t`${APP_NAME} notifies you when an HLD, LLD, chunk, quiz or set of manual tests is ready while you're in another app. If the test doesn't show, allow notifications in the system settings.`,
    t`Send a Test`,
  );
  if (!wantsTest) return;
  dismissTestNotification();
  dismissTestNotification = showNotification(
    { title: t`Test from ${APP_NAME}`, body: t`Notifications work.` },
    () => {},
    () => void explainNotificationsOff(),
  );
}

/**
 * Shows a system notification and returns a function that takes it away. When the OS refuses it, the reason goes to
 * the app log, the Dock icon bounces once instead and `onRefused` is called.
 */
function showNotification(
  { title, body }: Notice,
  onClick: () => void,
  onRefused: () => void = notificationAccess.refused,
): () => void {
  if (!Notification.isSupported()) return () => {};
  const notification = new Notification({ title, body });
  notification.on("click", onClick);
  notification.on("failed", (_event, error) => {
    appLog.write(`couldn't show a notification: ${error}`);
    app.dock?.bounce("informational");
    onRefused();
  });
  notification.show();
  return () => notification.close();
}

/** Opens a window; with `projectRoot`, it opens that project, and `onOpenFailed` hears why if it can't. */
function createWindow(projectRoot?: string, onOpenFailed = showOpenFailure): BrowserWindow {
  const window = new BrowserWindow({
    title: APP_NAME,
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 500,
    show: false,
    ...(SOURCE_RUN_ICON ? { icon: SOURCE_RUN_ICON } : {}),
    webPreferences: secureWebPreferences(PRELOAD_PATH),
  });
  const contents = window.webContents;
  // Spelling suggestions, Add to Dictionary, Cut/Copy/Paste on right-click (see context-menu.ts).
  contextMenu({ window, ...contextMenuChoices(app.isPackaged) });
  const webContentsId = contents.id;

  const listeners = new Set<(message: unknown) => void>();
  const transport: RpcTransport = {
    send(message) {
      if (!contents.isDestroyed()) contents.send(RPC_CHANNEL, message);
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const focusWindow = (): void => {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  const readyNotifier = createReadyNotifier({
    isAppFocused: () => BrowserWindow.getFocusedWindow() !== null,
    show: (notice, onClick) => showNotification(notice, onClick),
    focusWindow,
  });
  window.on("focus", () => {
    readyNotifier.clear();
    notificationAccess.focused();
  });

  let notify: RpcServer["notify"] = () => {};
  const session = createWindowSession({
    language,
    renderPage: pageRenderer,
    notify: (name, params) => notify(name, params),
    onStart: notificationAccess.stepStarted,
    onReady: readyNotifier.notify,
    env: process.env,
    apiKeys,
    cliKeys,
    chatGpt,
    openExternal: (url) => shell.openExternal(url),
    recents,
    openProjects,
    chooseFolder: async (title) => {
      const result = await dialog.showOpenDialog(window, {
        title,
        properties: ["openDirectory", "createDirectory"],
      });
      return result.canceled ? undefined : result.filePaths[0];
    },
    layoutDialogs: {
      chooseSavePath: async (defaultName) => {
        const result = await dialog.showSaveDialog(window, {
          title: t`Export layout`,
          defaultPath: defaultName,
          filters: [{ name: t`LarkCode layout`, extensions: ["json"] }],
        });
        return result.canceled ? undefined : result.filePath;
      },
      chooseOpenPath: async () => {
        const result = await dialog.showOpenDialog(window, {
          title: t`Import layout`,
          properties: ["openFile"],
          filters: [{ name: t`LarkCode layout`, extensions: ["json"] }],
        });
        return result.canceled ? undefined : result.filePaths[0];
      },
    },
    setTitle: (title) => window.setTitle(title),
    focusWindow,
    openInNewWindow: (root) => void createWindow(root),
    spawnPty,
    platform: process.platform,
    trustFile: defaultTrustFile(process.env),
    permissionsFile: defaultPermissionsFile(process.env),
    confirmEndpoint: async (endpoint) => {
      const { response } = await dialog.showMessageBox(window, {
        type: "warning",
        title: t`Allow this endpoint?`,
        message: t`Send your ${endpoint.apiKeyEnv} API key to ${endpoint.baseUrl}?`,
        detail: t`${trustQuestion(endpoint)}\n\nLarkCode remembers your answer for this endpoint.`,
        buttons: [t`Don't allow`, t`Allow`],
        defaultId: 0,
        cancelId: 0,
      });
      return response === 1;
    },
  });
  const server = serveRpc({
    transport,
    handlers: session.handlers,
    isUserError: (err): err is Error => err instanceof LarkCodeError,
    onBug: (err, method) => console.error(`LarkCode: ${method} failed unexpectedly`, err),
  });
  notify = server.notify;
  if (projectRoot !== undefined) {
    session.open(projectRoot).then(
      (view) => {
        // Already open in another window, which came to the front; this one isn't needed.
        if (view === null && !window.isDestroyed()) window.close();
      },
      (err: unknown) => onOpenFailed(projectRoot, err instanceof Error ? err.message : String(err)),
    );
  }
  connections.set(webContentsId, {
    deliver: (message) => {
      for (const listener of listeners) listener(message);
    },
    notify: server.notify,
  });

  // Keep the title the app sets, not the page's <title>.
  window.on("page-title-updated", (event) => event.preventDefault());
  window.once("ready-to-show", () => window.show());
  // Closing (or quitting) while a step runs asks first. Whatever the step finished is kept either way (see
  // `ResumeJournal`), so the answer only decides whether to wait for the rest.
  let isCloseConfirmed = false;
  window.on("close", (event) => {
    const step = isCloseConfirmed ? undefined : session.busyWith();
    if (step === undefined) {
      // Where closing the last window quits the app, its project is one to open again next time.
      if (process.platform !== "darwin" && BrowserWindow.getAllWindows().length === 1) isOpenWindowsListFinal = true;
      return;
    }
    event.preventDefault();
    void confirmClose(step);
  });
  const confirmClose = async (step: string): Promise<void> => {
    const wasQuitting = isQuitting;
    isQuitting = false;
    const { response } = await dialog.showMessageBox(window, {
      type: "question",
      message: t`LarkCode is still working. Close anyway?`,
      detail: t`Still running: ${step}.\n\nWhat it has finished so far is saved. Open the project again and press Resume to pick up where it stopped.`,
      buttons: [t`Keep Working`, t`Close Anyway`],
      defaultId: 0,
      cancelId: 0,
    });
    if (response !== 1 || window.isDestroyed()) {
      // The quit was called off, so the windows still open are the ones to reopen next time.
      if (wasQuitting) {
        isOpenWindowsListFinal = false;
        void openWindows.save(openProjects.projectRoots());
      }
      return;
    }
    isCloseConfirmed = true;
    // Let the step stop and save what it finished, but never hang the close on it.
    await Promise.race([session.stop(), new Promise((resolveWait) => setTimeout(resolveWait, STOP_WAIT_MS))]);
    if (!window.isDestroyed()) window.close();
    if (wasQuitting) app.quit();
  };
  window.on("closed", () => {
    readyNotifier.clear();
    session.dispose();
    server.close();
    connections.delete(webContentsId);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isExternalLink(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url, APP_URL)) event.preventDefault();
  });
  contents.on("will-redirect", (event, url) => {
    if (!isAppUrl(url, APP_URL)) event.preventDefault();
  });
  // The page never needs a <webview>; refuse one even if something manages to create it.
  contents.on("will-attach-webview", (event) => event.preventDefault());
  // A crashed page reloads instead of leaving a blank window; crashes and page errors go to the app log.
  watchRenderer(contents, appLog);

  void (DEV_SERVER_URL ? window.loadURL(DEV_SERVER_URL) : window.loadFile(RENDERER_FILE));
  return window;
}

ipcMain.on(RPC_CHANNEL, (event, message: unknown) => {
  // Only the app's own page may talk to the session.
  const frame = event.senderFrame;
  if (!frame || !isTrustedSender({ url: frame.url, isMainFrame: frame.parent === null }, APP_URL)) return;
  connections.get(event.sender.id)?.deliver(message);
});

/** Sends a menu command to the focused window's page, which carries it out like a button press. */
function sendCommand(command: MenuCommand): void {
  const window = BrowserWindow.getFocusedWindow();
  if (window) connections.get(window.webContents.id)?.notify("app.menuCommand", { command });
}

/**
 * Install Command Line Tool…: writes a `larkcode` launcher that runs the CLI bundled in this app, then offers to put
 * its folder on the PATH (the app can't see the terminal's PATH, so the user decides).
 */
async function installCommandLineTool(): Promise<void> {
  const home = app.getPath("home");
  const binDir = cliBinDir(process.platform, process.env, home);
  const cliScript = join(app.getAppPath(), "out", "main", "cli.js");
  const locationProblem = appLocationProblem(process.platform, process.execPath);
  if (locationProblem) {
    dialog.showErrorBox(t`The command line tool can't be installed from here`, locationProblem);
    return;
  }
  try {
    const target = await installCliLauncher(
      { platform: process.platform, execPath: process.execPath, cliScript },
      binDir,
    );
    const setup = pathSetup({ platform: process.platform, shell: process.env.SHELL, home, binDir });
    const { response } = await dialog.showMessageBox({
      type: "info",
      message: t`Installed the larkcode command at ${target}.`,
      detail: setup
        ? t`If a new terminal can't find larkcode, its folder isn't on your PATH yet. ${APP_NAME} can add this line to ${setup.file}:\n\n${setup.line}`
        : t`If a new terminal can't find larkcode, add ${binDir} to your Path in Settings > System > About > Advanced system settings > Environment Variables.`,
      buttons: setup ? [t`Done`, t`Add to ${basename(setup.file)}`] : [t`Done`],
      defaultId: 0,
      cancelId: 0,
    });
    if (!setup || response !== 1) return;
    const added = await addLineOnce(setup.file, setup.line);
    await dialog.showMessageBox({
      type: "info",
      message: added ? t`Added it to ${setup.file}.` : t`${setup.file} already has it.`,
      detail: t`Open a new terminal window, then try: larkcode doctor`,
    });
  } catch (err) {
    dialog.showErrorBox(
      t`The command line tool couldn't be installed`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

/** An entry of the Language menu, which changes the system language. */
function languageChoice(choice: Language | null, label: string, current: Language | null): MenuItemConstructorOptions {
  return {
    label,
    type: "radio",
    checked: choice === current,
    click: () => {
      language.choose(choice).catch((err: unknown) => {
        // The menu has already moved its mark; put it back.
        setMenus();
        dialog.showErrorBox(t`The language couldn't be saved`, err instanceof Error ? err.message : String(err));
      });
    },
  };
}

function buildMenu(): Menu {
  const isMac = process.platform === "darwin";
  const updatesItem: MenuItemConstructorOptions = {
    label: t`Check for Updates…`,
    click: () => void checkForUpdates(),
  };
  const apiKeysItem: MenuItemConstructorOptions = { label: t`API Keys…`, click: () => sendCommand("apiKeys") };
  const githubItem: MenuItemConstructorOptions = { label: t`GitHub…`, click: () => sendCommand("github") };
  const notificationsItem: MenuItemConstructorOptions = {
    label: t`Notifications…`,
    click: () => void openNotificationsHelp(),
  };
  const cliItem: MenuItemConstructorOptions = {
    label: t`Install Command Line Tool…`,
    click: () => void installCommandLineTool(),
  };
  const settingsItem: MenuItemConstructorOptions = {
    label: t`Settings…`,
    accelerator: "CmdOrCtrl+,",
    click: () => sendCommand("settings"),
  };
  const { setting } = language.view();
  const languageItem: MenuItemConstructorOptions = {
    // Named in both languages, so whoever can't read the one on screen still finds it.
    label: currentLanguage() === "en" ? t`Language` : `${t`Language`} / Language`,
    submenu: [
      languageChoice(null, t`Same as This Computer`, setting),
      { type: "separator" },
      ...LANGUAGES.map((choice) => languageChoice(choice, LANGUAGE_NAMES[choice], setting)),
    ],
  };
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: APP_NAME,
            submenu: [
              { role: "about" as const, label: t`About ${APP_NAME}` },
              updatesItem,
              cliItem,
              { type: "separator" as const },
              settingsItem,
              apiKeysItem,
              githubItem,
              notificationsItem,
              languageItem,
              { type: "separator" as const },
              { role: "services" as const, label: t`Services` },
              { type: "separator" as const },
              { role: "hide" as const, label: t`Hide ${APP_NAME}` },
              { role: "hideOthers" as const, label: t`Hide Others` },
              { role: "unhide" as const, label: t`Show All` },
              { type: "separator" as const },
              { role: "quit" as const, label: t`Quit ${APP_NAME}` },
            ],
          },
        ]
      : []),
    {
      label: t`File`,
      submenu: [
        { label: t`New Window`, accelerator: "CmdOrCtrl+Shift+N", click: () => createWindow() },
        { label: t`Open Project…`, accelerator: "CmdOrCtrl+O", click: () => sendCommand("openProject") },
        {
          label: t`Open Project in This Window…`,
          accelerator: "CmdOrCtrl+Shift+O",
          click: () => sendCommand("openProjectHere"),
        },
        ...(isMac
          ? []
          : [{ type: "separator" as const }, settingsItem, apiKeysItem, githubItem, notificationsItem, languageItem]),
        { type: "separator" },
        isMac ? { role: "close", label: t`Close Window` } : { role: "quit", label: t`Quit ${APP_NAME}` },
      ],
    },
    {
      label: t`Edit`,
      submenu: [
        { role: "undo", label: t`Undo` },
        { role: "redo", label: t`Redo` },
        { type: "separator" },
        { role: "cut", label: t`Cut` },
        { role: "copy", label: t`Copy` },
        { role: "paste", label: t`Paste` },
        ...(isMac ? [{ role: "pasteAndMatchStyle" as const, label: t`Paste and Match Style` }] : []),
        { role: "delete", label: t`Delete` },
        ...(isMac ? [] : [{ type: "separator" as const }]),
        { role: "selectAll", label: t`Select All` },
      ],
    },
    {
      label: t`Session`,
      submenu: [
        { label: t`Approve`, accelerator: "CmdOrCtrl+Enter", click: () => sendCommand("approve") },
        { label: t`Reject…`, accelerator: "CmdOrCtrl+Shift+Backspace", click: () => sendCommand("reject") },
        { label: t`Back`, accelerator: "CmdOrCtrl+Shift+B", click: () => sendCommand("back") },
        { label: t`Show Next Chunk`, accelerator: "CmdOrCtrl+Shift+Enter", click: () => sendCommand("next") },
        { label: t`Re-explain`, accelerator: "CmdOrCtrl+Shift+E", click: () => sendCommand("reexplain") },
        { type: "separator" },
        { label: t`Cancel`, accelerator: "CmdOrCtrl+.", click: () => sendCommand("cancel") },
      ],
    },
    {
      label: t`View`,
      submenu: [
        // Ctrl on every OS, as in other editors (Cmd+` switches windows on macOS).
        { label: t`Toggle Terminal`, accelerator: "Ctrl+`", click: () => sendCommand("toggleTerminal") },
        { label: t`New Terminal`, accelerator: "Ctrl+Shift+`", click: () => sendCommand("newTerminal") },
        { type: "separator" },
        { role: "reload", label: t`Reload` },
        { role: "forceReload", label: t`Force Reload` },
        { role: "toggleDevTools", label: t`Toggle Developer Tools` },
        { type: "separator" },
        { role: "resetZoom", label: t`Actual Size` },
        { role: "zoomIn", label: t`Zoom In` },
        { role: "zoomOut", label: t`Zoom Out` },
        { type: "separator" },
        { role: "togglefullscreen", label: t`Toggle Full Screen` },
      ],
    },
    {
      // The role has macOS list the open windows in it.
      role: "window",
      label: t`Window`,
      submenu: [
        { role: "minimize", label: t`Minimize` },
        { role: "zoom", label: t`Zoom` },
        ...(isMac
          ? [{ type: "separator" as const }, { role: "front" as const, label: t`Bring All to Front` }]
          : [{ role: "close" as const, label: t`Close Window` }]),
      ],
    },
    ...(isMac
      ? []
      : [{ label: t`Help`, submenu: [updatesItem, cliItem, { role: "about" as const, label: t`About ${APP_NAME}` }] }]),
  ];
  return Menu.buildFromTemplate(template);
}

/** Puts up the app's menus, in the language chosen now. */
function setMenus(): void {
  Menu.setApplicationMenu(buildMenu());
  if (process.platform === "darwin") {
    app.dock?.setMenu(Menu.buildFromTemplate([{ label: t`New Window`, click: () => createWindow() }]));
  }
}

/** Opens a window for each project open at the last quit that is still there, or one empty window. */
async function openStartWindows(): Promise<void> {
  const projects = (await openWindows.read()).filter(isFolder);
  if (projects.length === 0) {
    createWindow();
    return;
  }
  // A project that can't open again leaves its window on the start screen; there's no one to tell yet.
  const warn = (projectRoot: string, message: string) =>
    console.warn(`LarkCode: couldn't reopen ${projectRoot}: ${message}`);
  for (const projectRoot of projects) createWindow(projectRoot, warn);
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// A second launch (from the Dock, Start menu or a terminal) asks this instance for a window.
app.on("second-instance", () => {
  if (app.isReady()) createWindow();
});

void app.whenReady().then(async () => {
  if (!isFirstInstance) return;
  await language.start();
  // On macOS the dock shows the app bundle's icon, which is Electron's when running from source.
  if (SOURCE_RUN_ICON && process.platform === "darwin") app.dock?.setIcon(SOURCE_RUN_ICON);
  // The app asks for no permissions (camera, notifications, clipboard reads...), so every request is refused.
  electronSession.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  electronSession.defaultSession.setPermissionCheckHandler(() => false);
  const updates = startUpdates({
    updater: electronUpdater.autoUpdater,
    policy: updatePolicy({
      isPackaged: app.isPackaged,
      platform: process.platform,
      env: process.env,
      hasUpdateFeed: app.isPackaged && existsSync(join(process.resourcesPath, "app-update.yml")),
      isMacSigned: app.isPackaged && isMacSignedBuild(readFileSync(join(app.getAppPath(), "package.json"), "utf8")),
    }),
    currentVersion: app.getVersion(),
    prompts: {
      confirmRestart: async (version) => {
        const { response } = await dialog.showMessageBox({
          type: "info",
          message: t`LarkCode ${version} is ready to install.`,
          detail: t`Restart now to update, or it installs the next time you quit.`,
          buttons: [t`Restart Now`, t`Later`],
          defaultId: 0,
          cancelId: 1,
        });
        return response === 0;
      },
      inform: async (message) => {
        await dialog.showMessageBox({ type: "info", message });
      },
      log: (message) => console.warn(`LarkCode: ${message}`),
    },
  });
  checkForUpdates = () => updates.checkNow();
  setMenus();
  void openStartWindows();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("before-quit", () => {
  isQuitting = true;
  isOpenWindowsListFinal = true;
});

// A check or a preview server that still runs would go on without the app.
app.on("quit", killAllCommands);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
