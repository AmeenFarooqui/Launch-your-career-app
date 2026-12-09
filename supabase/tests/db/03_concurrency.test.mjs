// Real concurrency checks: every call runs in its own psql connection against committed data.
//   A. 6 simultaneous bookings by one student -> exactly 3 succeed (control: the old check-then-insert races)
//   B. a reservation in flight blocks a deactivation, and the sweep afterwards sees the booking
//   C. a deactivation in flight makes a new reservation fail
import { spawn } from "node:child_process";

const container = process.env.DB_CONTAINER;
const U = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const STUDENT = U(9001);
const counselorIds = [9101, 9102, 9103, 9104, 9105, 9106].map(U);

function psql(sql) {
  const started = Date.now();
  return new Promise((resolve) => {
    const p = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-t", "-A", "-q"]);
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, out: out.trim(), err: err.trim(), ms: Date.now() - started }));
    p.stdin.end(sql);
  });
}

const must = async (sql) => {
  const r = await psql(sql);
  if (r.code !== 0) throw new Error(`setup failed: ${r.err}`);
  return r.out;
};

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

const FIXTURE_IDS = `('${STUDENT}', ${counselorIds.map((c) => `'${c}'`).join(",")})`;
// Only ever delete rows this test created (they all have a conc- email).
const cleanup = () => must(`delete from auth.users where id in ${FIXTURE_IDS} and email like 'conc-%';`);

const day = (n) => `date_trunc('day', now() + interval '${n} days') + interval '10 hours'`;
const reserve = (counselor, n) =>
  `select id from public.reserve_booking('${STUDENT}', '${counselor}', ${day(n)}, ${day(n)} + interval '30 minutes', 'm', 'e');`;

async function main() {
  const foreign = await must(`select count(*) from auth.users where id in ${FIXTURE_IDS} and email not like 'conc-%';`);
  if (foreign !== "0") throw new Error("a real user already uses one of this test's fixed ids; refusing to run");
  await cleanup();
  await must(
    `insert into auth.users (id, instance_id, aud, role, email) values ` +
      [STUDENT, ...counselorIds].map((id, i) => `('${id}','00000000-0000-0000-0000-000000000000','authenticated','authenticated','conc-${i}@example.com')`).join(",") +
      `; insert into public.counselors (id, approved, calendar_connected) values ` +
      counselorIds.map((c) => `('${c}', true, true)`).join(",") + ";",
  );

  try {
    // ---- A0 control: the old pattern (count, then insert, no lock) must let more than 3 through ----
    const naive = (counselor, n) => `
      do $$ declare c int; begin
        select count(*) into c from public.bookings where student_id='${STUDENT}' and status='confirmed' and start_time > now();
        if c >= 3 then raise exception 'student_cap'; end if;
        perform pg_sleep(1);
        insert into public.bookings (student_id, counselor_id, start_time, end_time, google_event_id)
          values ('${STUDENT}', '${counselor}', ${day(n)}, ${day(n)} + interval '30 minutes', 'e');
      end $$;`;
    const control = await Promise.all(counselorIds.map((c, i) => psql(naive(c, 20 + i))));
    const controlOk = control.filter((r) => r.code === 0).length;
    assert(controlOk > 3, `control should race past the cap, but only ${controlOk} succeeded (test setup cannot detect the bug)`);
    console.log(`control: unlocked check-then-insert let ${controlOk} of 6 through (the bug is real)`);
    await must(`delete from public.bookings where student_id='${STUDENT}';`);

    // ---- A: reserve_booking under the same load ----
    const results = await Promise.all(counselorIds.map((c, i) => psql(`begin; ${reserve(c, 20 + i)} select pg_sleep(1); commit;`)));
    const ok = results.filter((r) => r.code === 0).length;
    const capped = results.filter((r) => r.err.includes("student_cap")).length;
    assert(ok === 3 && capped === 3, `expected 3 ok and 3 student_cap, got ${ok} ok, ${capped} capped: ${JSON.stringify(results.map((r) => r.err))}`);
    const stored = await must(`select count(*) from public.bookings where student_id='${STUDENT}' and status='confirmed';`);
    assert(stored === "3", `expected 3 stored bookings, found ${stored}`);
    console.log("A: 6 simultaneous bookings -> exactly 3 confirmed, 3 refused");
    await must(`delete from public.bookings where student_id='${STUDENT}';`);

    // ---- B: reservation in flight, deactivation must wait for it ----
    const c = counselorIds[0];
    const reservation = psql(`begin; ${reserve(c, 30)} select pg_sleep(2); commit;`);
    await new Promise((r) => setTimeout(r, 700));
    const deactivation = await psql(`update public.counselors set approved = false where id = '${c}';`);
    const res = await reservation;
    assert(res.code === 0, `reservation should have succeeded: ${res.err}`);
    assert(deactivation.ms >= 1000, `deactivation should have waited for the reservation (took ${deactivation.ms}ms)`);
    // The revocation itself cancels upcoming bookings (trigger), so it must have caught the in-flight one.
    const swept = await must(`select count(*) from public.bookings where counselor_id='${c}' and status='cancelled' and cancel_reason='counselor_deactivated' and start_time > now();`);
    assert(swept === "1", `the revocation must cancel the in-flight booking, cancelled ${swept}`);
    console.log(`B: deactivation waited ${deactivation.ms}ms for the in-flight booking, and cancelled it`);

    // ---- C: deactivation in flight, new reservation must be refused ----
    const c2 = counselorIds[1];
    const deact = psql(`begin; update public.counselors set approved = false where id = '${c2}'; select pg_sleep(2); commit;`);
    await new Promise((r) => setTimeout(r, 700));
    const late = await psql(reserve(c2, 31));
    await deact;
    assert(late.code !== 0 && late.err.includes("counselor_unavailable"), `late reservation should be refused, got code ${late.code}: ${late.err}`);
    assert(late.ms >= 1000, `late reservation should have waited for the deactivation (took ${late.ms}ms)`);
    const none = await must(`select count(*) from public.bookings where counselor_id='${c2}';`);
    assert(none === "0", `no booking may exist for the deactivated counselor, found ${none}`);
    console.log(`C: reservation waited ${late.ms}ms, then was refused for the deactivated counselor`);
  } finally {
    await cleanup();
  }
}

main().then(
  () => console.log("concurrency checks passed"),
  (e) => {
    console.error(e.message);
    process.exit(1);
  },
);
