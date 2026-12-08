// Runs every supabase/tests/db/*.sql and *.test.mjs against the LOCAL Supabase database.
// Needs `npx supabase start` running and `docker` on PATH.
//   node supabase/tests/db/run.mjs [name-filter]
// .sql files run inside psql (they must `begin;` ... `rollback;` and use `assert`).
// .test.mjs files are run with node and get DB_CONTAINER in the environment.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const filter = process.argv[2] ?? "";

const ps = spawnSync("docker", ["ps", "--format", "{{.Names}}"], { encoding: "utf8" });
const container = ps.stdout?.split("\n").find((n) => n.startsWith("supabase_db_"));
if (!container) {
  console.error("No supabase_db_* container is running. Run `npx supabase start` first.");
  process.exit(2);
}

let failed = 0;
for (const file of readdirSync(dir).sort()) {
  if (!file.includes(filter)) continue;
  let r;
  if (file.endsWith(".sql")) {
    r = spawnSync(
      "docker",
      ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q"],
      { input: readFileSync(join(dir, file)), encoding: "utf8" },
    );
  } else if (file.endsWith(".test.mjs")) {
    r = spawnSync(process.execPath, [join(dir, file)], {
      encoding: "utf8",
      env: { ...process.env, DB_CONTAINER: container },
    });
  } else continue;

  if (r.status === 0) {
    console.log(`PASS  ${file}`);
  } else {
    failed++;
    console.log(`FAIL  ${file}\n${r.stdout}\n${r.stderr}`);
  }
}
console.log(failed ? `\n${failed} test file(s) failed` : "\nall database tests passed");
process.exit(failed ? 1 : 0);
