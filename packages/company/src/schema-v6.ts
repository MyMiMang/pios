// Only the statement goes into the new digest. SQLite places an added column
// immediately before the first table constraint in sqlite_schema.sql.
const column = "imported_files_json TEXT NOT NULL DEFAULT '[]' CHECK(json_type(imported_files_json)='array')";
export const v6Statements = ["ALTER TABLE inbox_messages ADD COLUMN " + column] as const;

export function expectedV6Object(sql: string) {
  return sql.startsWith("CREATE TABLE inbox_messages (")
    ? sql.replace("created_at INTEGER NOT NULL,", "created_at INTEGER NOT NULL, " + column + ",")
    : sql;
}
