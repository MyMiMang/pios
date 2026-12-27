// Voice routes are additive so schema-v2..v14 checksums remain immutable.
const fastColumn = "voice_fast_json TEXT";
const slowColumn = "voice_slow_json TEXT";
export const v15Statements = [
  "ALTER TABLE chat_routes ADD COLUMN " + fastColumn,
  "ALTER TABLE chat_routes ADD COLUMN " + slowColumn,
] as const;

export function expectedV15Object(sql: string): string {
  if (!sql.startsWith("CREATE TABLE chat_routes (")) return sql;
  return sql.replace("  ) STRICT", "  , voice_fast_json TEXT, voice_slow_json TEXT) STRICT");
}
