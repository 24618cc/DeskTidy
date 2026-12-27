export interface CategoryStat {
  category: string;
  count: number;
  bytes: number;
}

export interface EntryItem {
  name: string;
  path: string;
  isDir: boolean;
  bytes: number;
}

export interface ScanResult {
  root: string;
  totalFiles: number;
  totalBytes: number;
  totalDirs: number;
  categories: CategoryStat[];
  topEntries: EntryItem[];
  elapsedMs: number;
}
