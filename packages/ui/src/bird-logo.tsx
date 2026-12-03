import { BIRD_LOGO_DATA_URL } from "./logo.js";

/**
 * Larkun, the LarkCode bird. Decorative (empty alt) because it always sits next to text that names the app or the
 * project; the white sticker outline keeps it readable on both the light and dark themes.
 */
export function BirdLogo({ size, className }: { size: number; className?: string }) {
  return (
    <img
      src={BIRD_LOGO_DATA_URL}
      alt=""
      width={size}
      height={size}
      className={className ? `bird-logo ${className}` : "bird-logo"}
      draggable={false}
    />
  );
}
