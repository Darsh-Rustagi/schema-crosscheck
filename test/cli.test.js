import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const cli = join(root, "src/cli.js");
function run(args) { return spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" }); }

test("shows help and validates command arguments", () => {
    const help = run(["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /schema-crosscheck compare/);
    assert.equal(run(["unknown"]).status, 2);
    assert.equal(run(["check", "schemas"]).status, 2);
    assert.equal(run(["compare"]).status, 2);
});

test("compare CLI prints readable output and valid JSON with correct exit code", () => {
    const args = ["compare", "schemas/user.schema.json", "schemas/user.cases.json"];
    const text = run(args);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /2 inputs: 2 agreements, 0 mismatches/);
    const json = run([...args, "--format", "json"]);
    assert.equal(json.status, 0, json.stderr);
    assert.equal(JSON.parse(json.stdout).agreements, 2);
});

test("compare CLI supports auto-discovering cases file for single schema", () => {
    const args = ["compare", "schemas/user.schema.json"];
    const text = run(args);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /2 agreements/);
});

test("compare CLI batch mode scans directory and pairs schemas with cases", () => {
    const args = ["compare", "schemas"];
    const text = run(args);
    assert.equal(text.status, 1); // 1 because dynamic-ref has a mismatch
    assert.match(text.stdout, /Batch summary:/);
    assert.match(text.stdout, /user\.schema\.json/);
    assert.match(text.stdout, /dynamic-ref\.schema\.json/);

    const json = run(["compare", "schemas", "--format", "json"]);
    assert.equal(json.status, 1);
    const parsed = JSON.parse(json.stdout);
    assert.equal(parsed.batch, true);
    assert.equal(parsed.schemasScanned, 2);
    assert.equal(parsed.totalMismatches, 1);
});

test("compare and check output junit XML format", () => {
    const checkJunit = run(["check", "schemas", "--target", "Zod", "--unsupported", "$dynamicRef", "--format", "junit"]);
    assert.equal(checkJunit.status, 1);
    assert.match(checkJunit.stdout, /<testsuites name="schema-crosscheck-check"/);
    assert.match(checkJunit.stdout, /<failure message=/);

    const compJunit = run(["compare", "schemas/user.schema.json", "schemas/user.cases.json", "--format", "junit"]);
    assert.equal(compJunit.status, 0);
    assert.match(compJunit.stdout, /<testsuites name="schema-crosscheck-compare"/);
    assert.match(compJunit.stdout, /<testcase classname=.* name="valid user"/);
});

test("compare and check output github actions workflow annotations", () => {
    const checkGh = run(["check", "schemas", "--target", "Zod", "--unsupported", "$dynamicRef", "--format", "github"]);
    assert.equal(checkGh.status, 1);
    assert.match(checkGh.stdout, /::warning file=.*title=Unsupported Keyword \$dynamicRef::/);

    const compGh = run(["compare", "schemas/dynamic-ref.schema.json", "schemas/dynamic-ref.cases.json", "--format", "github"]);
    assert.equal(compGh.status, 1);
    assert.match(compGh.stdout, /::error file=.*title=Validation Mismatch/);
});

test("check CLI returns warning exit code and machine-readable output", () => {
    const args = ["check", "schemas", "--target", "Zod", "--unsupported", "$dynamicRef"];
    const text = run(args);
    assert.equal(text.status, 1);
    assert.match(text.stdout, /Potential issues: 2/);
    const json = run([...args, "--format", "json"]);
    assert.equal(json.status, 1);
    assert.equal(JSON.parse(json.stdout).issues.length, 2);
    assert.equal(json.stderr, "");
});

test("reports missing files, malformed JSON, and schema compilation errors", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "schema-crosscheck-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    assert.equal(run(["compare", join(dir, "missing.json"), join(dir, "cases.json")]).status, 2);
    const schemaPath = join(dir, "schema.json");
    const casesPath = join(dir, "cases.json");
    await writeFile(schemaPath, "{");
    await writeFile(casesPath, "[]");
    assert.equal(run(["compare", schemaPath, casesPath]).status, 2);
    await writeFile(schemaPath, JSON.stringify({ $ref: "#/$defs/missing", $defs: {} }));
    await writeFile(casesPath, JSON.stringify([{ name: "case", input: {} }]));
    const failed = run(["compare", schemaPath, casesPath, "--format", "json"]);
    assert.equal(failed.status, 2);
    assert.equal(JSON.parse(failed.stdout).conversionSucceeded, false);
});

test("strict flag fails batch compare if a schema has no cases file", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "schema-crosscheck-strict-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(join(dir, "item.schema.json"), JSON.stringify({ type: "string" }));
    const result = run(["compare", dir, "--strict"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Missing cases file/);
});

test("directory scans skip hidden and dependency directories", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "schema-crosscheck-scan-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(join(dir, "schema.json"), JSON.stringify({ type: "string" }));
    for (const ignored of ["node_modules", ".git", ".cache"]) {
        const subdir = join(dir, ignored);
        await mkdir(subdir);
        await writeFile(join(subdir, "not-a-schema.json"), "invalid");
    }
    const result = run(["check", dir, "--target", "Zod", "--unsupported", "$ref", "--format", "json"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).filesScanned, 1);
});

test("generate CLI writes valid cases to stdout or file", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "schema-crosscheck-gen-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const schemaPath = join(dir, "person.json");
    await writeFile(schemaPath, JSON.stringify({ type: "object", properties: { name: { type: "string" } }, required: ["name"] }));
    const stdoutRun = run(["generate", schemaPath]);
    assert.equal(stdoutRun.status, 0);
    const cases = JSON.parse(stdoutRun.stdout);
    assert.ok(cases.length > 0);

    const outPath = join(dir, "person.cases.json");
    const fileRun = run(["generate", schemaPath, "--out", outPath]);
    assert.equal(fileRun.status, 0);
    assert.match(fileRun.stdout, /written to/i);
});

test("compare CLI with --generate auto-generates cases when no cases file is present", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "schema-crosscheck-compare-gen-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const schemaPath = join(dir, "auto.schema.json");
    await writeFile(schemaPath, JSON.stringify({ type: "string" }));
    const result = run(["compare", schemaPath, "--generate"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Compared \d+ inputs/);
});

test("diff CLI detects schema regressions and formats junit and github", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "schema-crosscheck-diff-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const v1Path = join(dir, "v1.json");
    const v2Path = join(dir, "v2.json");
    await writeFile(v1Path, JSON.stringify({ type: "object", properties: { email: { type: "string" } } }));
    await writeFile(v2Path, JSON.stringify({ type: "object", properties: { email: { type: "string", format: "email" } } }));

    const textRes = run(["diff", v1Path, v2Path]);
    assert.equal(textRes.status, 1);
    assert.match(textRes.stdout, /REGRESSIONS/);

    const jsonRes = run(["diff", v1Path, v2Path, "--format", "json"]);
    assert.equal(jsonRes.status, 1);
    const diffData = JSON.parse(jsonRes.stdout);
    assert.equal(diffData.hasRegressions, true);
    assert.ok(diffData.regressionCount > 0);

    const junitRes = run(["diff", v1Path, v2Path, "--format", "junit"]);
    assert.equal(junitRes.status, 1);
    assert.match(junitRes.stdout, /<testsuites name="schema-crosscheck-diff"/);

    const ghRes = run(["diff", v1Path, v2Path, "--format", "github"]);
    assert.equal(ghRes.status, 1);
    assert.match(ghRes.stdout, /::error file=/);
});
