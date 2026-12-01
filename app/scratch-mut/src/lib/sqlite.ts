// Browser preview only: there is no SQLite here. db.ts keeps the preview's state in localStorage instead.
import type { SqlDb } from './sql';

export const DB_NAME = 'keepandtoss.db';
export const openDb: (() => Promise<SqlDb>) | null = null;
