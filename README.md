# schema-crosscheck

`schema-crosscheck` is a JavaScript tool by Darsh Rustagi for finding configured JSON Schema compatibility risks, comparing validation outcomes between Ajv and Zod 4, diagnosing the semantic root causes of validation discrepancies, and gating schema migrations in CI.

## Requirements and install

Node.js 20 or newer is required.

```sh
npm install
npm test
npm link                    # optional: install the CLI locally
```

Install in your project:
```sh
npm install --save-dev schema-crosscheck
```

Optional peer dependency:
```sh
npm install --save-dev ajv-formats # enables full Ajv semantic format validation
```

The runtime dependencies are [Ajv](https://ajv.js.org/) and [Zod 4](https://zod.dev/). If `ajv-formats` is present, it is automatically loaded for semantic formats (e.g. `email`, `date-time`, `uuid`). The test suite and CLI use Node.js built-ins.

---

## CLI

### 1. Scan Schemas for Unsupported Keywords (`check`)

Scan a schema file or directory for keywords not supported by your target validator:

```sh
# Human-readable text output
schema-crosscheck check ./schemas --target Zod --unsupported '$dynamicRef,$dynamicAnchor'

# Machine-readable JSON output
schema-crosscheck check ./schemas --target Zod --unsupported '$dynamicRef' --format json

# CI Formats: JUnit XML or GitHub Actions Annotations
schema-crosscheck check ./schemas --target Zod --unsupported '$dynamicRef' --format junit
schema-crosscheck check ./schemas --target Zod --unsupported '$dynamicRef' --format github
```

### 2. Compare Validation Outcomes (`compare`)

#### Single Schema Compare
Compare a schema with a cases file or auto-discover its sibling `.cases.json`:

```sh
# Auto-discovers ./schemas/user.cases.json if omitted
schema-crosscheck compare ./schemas/user.schema.json

# Explicit schema and cases file
schema-crosscheck compare ./schemas/user.schema.json ./schemas/user.cases.json

# JSON, JUnit XML, or GitHub Actions workflow annotations
schema-crosscheck compare ./schemas/user.schema.json --format json
schema-crosscheck compare ./schemas/user.schema.json --format junit
schema-crosscheck compare ./schemas/user.schema.json --format github
```

#### Batch Directory Compare
Scan an entire directory of schemas. Pairs `*.schema.json` with matching `*.cases.json` automatically:

```sh
schema-crosscheck compare ./schemas
schema-crosscheck compare ./schemas --format json
schema-crosscheck compare ./schemas --format junit > test-results.xml
schema-crosscheck compare ./schemas --strict # error if any schema lacks a cases file
```

### Case file format:

```json
[
  { "name": "valid user", "input": { "name": "Alex", "age": 20 } },
  { "name": "invalid age", "input": { "name": "Alex", "age": "wrong" } }
]
```

Raw inputs are also supported: `[ { "name": "Alex", "age": 20 }, "wrong" ]`.

### Exit codes:
- `0`: Success (no warnings or mismatches found).
- `1`: Configured scanner warnings or validation mismatches found.
- `2`: Execution error (missing files, malformed JSON, schema compilation failure, or `--strict` missing cases).

---

## Discrepancy Diagnostics

When Ajv and Zod produce different validation results on the same input, `schema-crosscheck` automatically categorizes the root cause:

| Category | Diagnostic Explanation |
| :--- | :--- |
| `format-keyword` | Schema defines a `format` (e.g. `email`, `uuid`). Ajv ignores formats by default in v8 without `ajv-formats`, while Zod enforces them. |
| `additional-properties` | JSON Schema permits additional properties by default unless `additionalProperties: false` is configured, while Zod objects strip or handle them differently. |
| `optional-vs-nullable` | Fields omitted from `required` are optional in JSON Schema; Zod fields require `.optional()` or `.nullable()`. |
| `coercion` | Input contains a serialized primitive (e.g. `"123"` instead of `123`). |
| `type-mismatch` | Validators disagreed on primitive type validation. |
| `unsupported-feature` | Schema utilizes constructs unsupported by the importer (e.g. `$dynamicRef`). |

---

## JavaScript API

```js
import { checkSchema, compareSchema, classifyMismatch } from "schema-crosscheck";

// 1. Scan schema
const issues = checkSchema(schema, {
  target: "Zod",
  unsupportedKeywords: ["$dynamicRef"]
});

// 2. Compare schema validation
const report = compareSchema(schema, [
  { name: "valid user", input: { name: "Alex", age: 20 } },
  { name: "invalid email", input: { name: "Alex", age: 20, email: "invalid" } }
]);

console.log(report.conversionSucceeded); // true
console.log(report.agreements);          // 1
console.log(report.mismatches);
// [
//   {
//     name: "invalid email",
//     ajv: { accepts: true, errors: [] },
//     zod: { accepts: false, errors: [...] },
//     category: "format-keyword",
//     explanation: "Schema specifies format(s) [email]. In Ajv v8, formats are ignored unless 'ajv-formats' is loaded..."
//   }
// ]
```

---

## CI / GitHub Actions Integration

Add schema validation cross-checking directly into your GitHub Actions workflow:

```yaml
- name: Cross-check JSON Schemas with Zod
  run: npx schema-crosscheck compare ./schemas --format github
```

Or generate JUnit reports for your CI test dashboard:

```yaml
- name: Run Schema Crosscheck
  run: npx schema-crosscheck compare ./schemas --format junit > schema-results.xml
- name: Publish Test Report
  uses: mikepenz/action-junit-report@v4
  if: always()
  with:
    report_paths: 'schema-results.xml'
```

---

## License

Distributed under the MIT License. See [LICENSE](LICENSE).
