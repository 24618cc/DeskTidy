export interface DesktopItem {
  path: string;
  name: string;
  /** shortcut | folder | file */
  kind: string;
  target: string | null;
  /** data:image/png;base64,... */
  icon: string | null;
  count: number;
  last: number;
}
