// Guards the SAT-style question bank in src/data/sat. A wrong key or a missing table would silently
// teach students the wrong thing, so every item is checked, and so is the answer-position balance
// (an earlier version had every reading/writing answer in position A, so "always pick A" scored 100%).
const math = require("../src/data/sat/math.json");
const readingWriting = require("../src/data/sat/readingWriting.json");

const DOMAINS = {
  math: ["algebra", "advanced-math", "problem-solving-and-data-analysis", "geometry-and-trigonometry"],
  "reading-writing": ["craft-and-structure", "expression-of-ideas", "information-and-ideas", "standard-english-conventions"],
};
const DIFFICULTIES = ["easy", "medium", "hard"];
const LETTERS = ["A", "B", "C", "D"];
const text = (v) => typeof v === "string" && v.trim().length > 0;

// Returns a list of problems with one question; an empty list means the item is sound.
function problemsWith(q) {
  const out = [];
  if (!text(q.id) || !/^(math|rw)-\d{4}$/.test(q.id)) out.push("id must look like math-0001 or rw-0001");
  if (!DOMAINS[q.section]) out.push(`unknown section ${q.section}`);
  else if (!DOMAINS[q.section].includes(q.domain)) out.push(`domain ${q.domain} does not belong to ${q.section}`);
  if (!DIFFICULTIES.includes(q.difficulty)) out.push(`bad difficulty ${q.difficulty}`);
  if (!text(q.skill)) out.push("missing skill");
  if (!text(q.question)) out.push("missing question text");
  if (q.passage !== null && q.passage !== undefined && !text(q.passage)) out.push("passage must be null or text");
  if (!text(q.explanation)) out.push("missing explanation");

  if (q.format === "mc") {
    const ids = (q.options ?? []).map((o) => o.id);
    if (ids.join(",") !== LETTERS.join(",")) out.push(`options must be A, B, C, D in order, got ${ids.join(",")}`);
    const texts = (q.options ?? []).map((o) => o.text);
    if (!texts.every(text)) out.push("every option needs text");
    if (new Set(texts).size !== texts.length) out.push("two options have identical text");
    if (!ids.includes(q.correctAnswer)) out.push(`correctAnswer ${q.correctAnswer} is not one of the options`);
    // the explanation must agree with the key
    if (!new RegExp(`^Choice ${q.correctAnswer} is correct`).test(q.explanation ?? "")) {
      out.push(`explanation does not start with "Choice ${q.correctAnswer} is correct"`);
    }
  } else if (q.format === "spr") {
    if (!text(String(q.correctAnswer ?? ""))) out.push("student-produced response needs a correctAnswer");
    if (!Array.isArray(q.acceptedAnswers) || !q.acceptedAnswers.map(String).includes(String(q.correctAnswer))) {
      out.push("acceptedAnswers must include the correctAnswer");
    }
  } else {
    out.push(`unknown format ${q.format}`);
  }

  if (q.table) {
    const { headers, rows } = q.table;
    if (!Array.isArray(headers) || !headers.length) out.push("table needs headers");
    else if (!Array.isArray(rows) || !rows.length || rows.some((r) => !Array.isArray(r) || r.length !== headers.length)) {
      out.push("every table row must have one cell per header");
    }
  }
  // the text points at a table the item does not carry
  if (/\b(the|following) table\b|\btable shows\b/i.test(`${q.passage ?? ""} ${q.question}`) && !q.table) {
    out.push("refers to a table but has no table");
  }
  return out;
}

describe("the validator itself catches broken questions", () => {
  const good = {
    id: "math-0001", section: "math", domain: "algebra", skill: "linear-equations", difficulty: "easy", passage: null,
    question: "If 3x + 7 = 22, what is x?", format: "mc", correctAnswer: "B",
    options: [{ id: "A", text: "3" }, { id: "B", text: "5" }, { id: "C", text: "7" }, { id: "D", text: "9" }],
    explanation: "Choice B is correct. 3x = 15.",
  };
  const withChange = (change) => ({ ...good, ...change });

  test("a sound item has no problems", () => expect(problemsWith(good)).toEqual([]));
  test("a key that is not an option", () => expect(problemsWith(withChange({ correctAnswer: "E" })).join()).toMatch(/not one of the options/));
  test("an explanation that disagrees with the key", () =>
    expect(problemsWith(withChange({ explanation: "Choice C is correct." })).join()).toMatch(/does not start with/));
  test("duplicate option text", () =>
    expect(problemsWith(withChange({ options: good.options.map((o) => ({ ...o, text: "5" })) })).join()).toMatch(/identical text/));
  test("a missing table", () =>
    expect(problemsWith(withChange({ passage: "The table shows the results." })).join()).toMatch(/no table/));
  test("a ragged table", () =>
    expect(problemsWith(withChange({ table: { headers: ["a", "b"], rows: [["1"]] } })).join()).toMatch(/one cell per header/));
  test("a student-produced answer that is not accepted", () =>
    expect(problemsWith(withChange({ format: "spr", options: [], correctAnswer: "5", acceptedAnswers: ["6"] })).join()).toMatch(/acceptedAnswers/));
});

describe.each([
  ["math", math, "math"],
  ["reading and writing", readingWriting, "reading-writing"],
])("the %s question bank", (_label, items, section) => {
  test("has questions, all in the right section", () => {
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((q) => q.section === section)).toBe(true);
  });

  test("every question is sound", () => {
    const problems = items.flatMap((q) => problemsWith(q).map((p) => `${q.id}: ${p}`));
    expect(problems).toEqual([]);
  });

  test("the keyed answer reads cleanly in the blank, with no doubled punctuation", () => {
    // e.g. a blank followed by a comma while the choice already ends in a comma gives "Moreover,, bamboo"
    const doubled = items
      .filter((q) => q.format === "mc" && q.passage && q.passage.includes("_____"))
      .filter((q) => {
        const filled = q.passage.replace("_____", q.options.find((o) => o.id === q.correctAnswer).text);
        return /([,;:.])\s*\1|,\s*[;:.]|[;:.]\s*,/.test(filled);
      })
      .map((q) => q.id);
    expect(doubled).toEqual([]);
  });

  test("answer positions are balanced, so guessing one letter does not win", () => {
    const mc = items.filter((q) => q.format === "mc");
    for (const letter of LETTERS) {
      const share = mc.filter((q) => q.correctAnswer === letter).length / mc.length;
      expect({ letter, tooRare: share < 0.15 }).toEqual({ letter, tooRare: false });
      expect({ letter, tooCommon: share > 0.4 }).toEqual({ letter, tooCommon: false });
    }
  });
});

test("question ids are unique across the whole bank", () => {
  const ids = [...math, ...readingWriting].map((q) => q.id);
  expect(new Set(ids).size).toBe(ids.length);
});
