import { fileKind } from "@larkcode/schema";

/**
 * Whether a project with these `paths` already has a program in it, so its designs describe only what changes. A folder
 * with nothing but documents, settings and assets is still a new project.
 */
export function hasProgram(paths: readonly string[]): boolean {
  return paths.some((path) => fileKind(path) === "code");
}

const KNOWN_PROJECT =
  "The project already has code, and the user knows it. Describe what this work adds or changes, not the product as a " +
  "whole. What stays as it is gets a passing mention at most, where the reader needs it to follow the change. This wins " +
  "over anything in your instructions that asks for the whole:\n";

/** Work that isn't a change to what is there, so nothing about it is known yet. */
const SEPARATE_WORK =
  "If the request is for a separate program beside the existing one, or to rebuild it, describe that new part in full.";

/** Keeps the High Level Design of an existing project to what the work changes. */
export const HLD_CHANGES_RULE =
  `${KNOWN_PROJECT}` +
  "- existingStack: the languages, frameworks and test tools the work builds on and leaves as they are, in one short " +
  "sentence without reasons.\n" +
  "- techStack: only what the work adds, replaces, upgrades or starts to use differently, one entry each. Never an entry " +
  "to say that something stays. Empty when the stack doesn't change.\n" +
  "- background: what exists today only where the work touches it, in a sentence or two.\n" +
  "- userRequirements, functionalRequirements, risks and decisions: only about new or changed behaviour. Something that " +
  "has to keep working is worth a line only where this work could break it.\n" +
  "- diagrams: only the new or changed components and connections, with the existing components they connect to " +
  'directly. Mark what is new or changed in its label, such as A["Image store (new)"]. Never draw the rest of the ' +
  "system. Leave diagrams empty when no component or connection changes.\n" +
  "- designDirection, designSystem and mocks: only for the screens the work adds or changes, with the look they keep " +
  "from the project in a sentence. A mock of a changed screen still draws the whole screen as it will look. Leave all " +
  "three empty when no screen changes how it looks.\n" +
  SEPARATE_WORK;

/** Keeps the Low Level Design of an existing project to what the work changes. */
export const LLD_CHANGES_RULE =
  `${KNOWN_PROJECT}` +
  "- overview: only the components the work adds or changes, and how they fit what is there.\n" +
  "- fileStructure: only the files the plan adds, changes, moves or removes, inside their folders, each marked new, " +
  "changed, moved or removed.\n" +
  "- diagrams: an architecture diagram only when components or their connections change, and a flow diagram only for a " +
  "flow that is new or changes. In a flow that changes, draw the new and changed steps and sum up the others in one " +
  "step. Mark what is new or changed in its label.\n" +
  '- dataSchemas: only new or changed models, fields, requests and events; "None." when there are none.\n' +
  "The items of the chunks still list everything the plan adds or changes, in full detail.\n" +
  SEPARATE_WORK;
