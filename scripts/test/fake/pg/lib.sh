# Shared by the fake psql, pg_dump and pg_restore (scripts/test/fake/pg/), which stand in for the
# PostgreSQL client tools in the backup and restore containers (deploy/nas/backup/beacon-backup).
# (Next to them, a fake mv gives macOS GNU mv's -T, as the containers have; see fake/pg/mv.)
# They model the databases on top of the fake Docker's (scripts/test/fake/docker), in $FAKE:
#
#   db                the database beacon: one line of content, as the fake Docker keeps it
#                     ("<missing>": no such database; "<invalid>": a DROP was interrupted)
#   dbs/<name>        any other database, the same way (no file: no such database)
#   pin-lock, pin-held, pin-pid, pin-snapshot
#                     the backup's session: the advisory lock it took, whether it's still open,
#                     its process, the snapshot it exported
#   steps             what happened, one line each, in order (the fake Docker and curl add theirs)
#   fail-<tool>       makes that tool fail (fail-pg_dump, fail-pg_restore, fail-create, fail-rename)
#   fail-second-rename
#                     the next transaction of renames goes through, the one after fails
#   lose-rename-reply renames go through, but psql fails as if the reply was lost
#   pin-drop          the next pg_dump ends the backup's session, as a lost connection would
#   pin-lost          the server ended the backup's session meanwhile: psql still runs, but the
#                     unlock finds no lock (false)
#   pin-disconnect    the connection broke meanwhile: psql fails at the unlock
#   truncate-pgdump   the next pg_dump's file is cut short
#   pg_dump-hold      pg_dump waits (with pg_dump-waiting there) until the trigger is removed
#   restore-loses-rows
#                     pg_restore loads one row less than the dump has
#   dbsize            what pg_database_size says, in bytes (100000 when it's missing)
#   collation-<name>  that database's default collation ignores punctuation, as en_US does: a
#                     list of tables ordered by it, not by COLLATE "C", puts content before
#                     _sqlx_migrations
#
# A database's tables follow from its content: _sqlx_migrations has one row per "+<rev>" in it
# (each version that started added one), content as many as it has characters; empty content
# means no tables at all.
F="${FAKE:?FAKE must point to the fake Docker state directory}"
mkdir -p "$F/dbs"

db_file() { if [ "$1" = beacon ]; then printf '%s' "$F/db"; else printf '%s' "$F/dbs/$1"; fi; }
db_get() { local f; f="$(db_file "$1")"; if [ -f "$f" ]; then cat "$f"; else echo "<missing>"; fi; }
db_set() { printf '%s\n' "$2" > "$(db_file "$1")"; }
db_del() { if [ "$1" = beacon ]; then echo "<missing>" > "$F/db"; else rm -f "$F/dbs/$1"; fi; }
step() { printf '%s\n' "$*" >> "$F/steps"; }
fail_if() { if [ -e "$F/fail-$1" ]; then echo "fake $1: failed" >&2; exit 1; fi; }
migrations_of() { printf '%s' "$1" | tr -cd '+' | wc -c | tr -d ' '; }
tables_of() {
  [ -n "$1" ] || return 0
  printf 'public._sqlx_migrations\t%s\n' "$(migrations_of "$1")"
  printf 'public.content\t%s\n' "${#1}"
}
# tables_in_order <database> <query>: its tables and row counts, in the order the query asks for.
tables_in_order() {
  case "$2" in
    *'COLLATE "C"'*) tables_of "$(db_get "$1")" ;;
    *) if [ -e "$F/collation-$1" ]; then tables_of "$(db_get "$1")" | sort -r; else tables_of "$(db_get "$1")"; fi ;;
  esac
}
dump_ok() { [ "$(head -n 1 "$1" 2> /dev/null)" = PGDMP-fake ]; }
dump_whole() { dump_ok "$1" && [ "$(tail -n 1 "$1")" = END ]; }
dump_content() { sed -n 's/^DB://p' "$1"; }
