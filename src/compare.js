import Ajv from "ajv";
import Ajv2019 from "ajv/dist/2019.js";
import Ajv2020 from "ajv/dist/2020.js";
import * as z from "zod";
import { createRequire } from "node:module";
import { visitSchemas } from "./check.js";
import { analyzeFormats, findSchemaFormats, getFormatInfo } from "./formats.js";

const require = createRequire(import.meta.url);

let ajvFormatsPlugin = null;
try {
    const mod = require("ajv-formats");
    ajvFormatsPlugin = mod.default || mod;
} catch {
    // ajv-formats optional peer dependency not installed
}

export { findSchemaFormats };

function createAjv(schema, options = {}) {
    const dialect = schema && typeof schema === "object" ? schema.$schema : "";
    const ajvOptions = {
        allErrors: true,
        strict: false,
        strictFormats: false,
        ...(options.ajvOptions || {})
    };
    let validator;
    if (typeof dialect === "string" && dialect.includes("2020-12")) validator = new Ajv2020(ajvOptions);
    else if (typeof dialect === "string" && dialect.includes("2019-09")) validator = new Ajv2019(ajvOptions);
    else if (!dialect || dialect.includes("draft-07") || dialect.includes("draft/7")) validator = new Ajv(ajvOptions);
    else throw new Error(`Unsupported JSON Schema dialect: ${dialect}`);

    let ajvFormatsLoaded = false;
    if (options.formats !== false && ajvFormatsPlugin) {
        try {
            ajvFormatsPlugin(validator);
            ajvFormatsLoaded = true;
        } catch {
            ajvFormatsLoaded = false;
        }
    }
    return { validator, ajvFormatsLoaded };
}

function normalizeCases(inputs) {
    if (!Array.isArray(inputs) || inputs.length === 0) {
        throw new TypeError("inputs must be a non-empty array.");
    }
    return inputs.map((item, index) => {
        if (item && typeof item === "object" && !Array.isArray(item) && Object.hasOwn(item, "input")) {
            if (item.name !== undefined && typeof item.name !== "string") {
                throw new TypeError(`inputs[${index}].name must be a string.`);
            }
            return { index, name: item.name ?? `input ${index + 1}`, input: item.input };
        }
        return { index, name: `input ${index + 1}`, input: item };
    });
}

function summarizeZodError(error) {
    return error.issues.map(({ code, path, message }) => ({ code, path, message }));
}

export function classifyMismatch({ schema, input, ajv, zod, unsupportedFeatures = [], formatsFound = [] }) {
    if (unsupportedFeatures && unsupportedFeatures.length > 0) {
        return {
            classification: "unsupported-feature",
            category: "unsupported-feature",
            explanation: `Disagreement involves unsupported schema features: ${unsupportedFeatures.map((f) => f.keyword).join(", ")}.`
        };
    }

    // 1. Semantic format check
    if (formatsFound && formatsFound.length > 0) {
        const hasAjvFormatError = ajv?.errors?.some((e) => e.keyword === "format");
        const hasZodFormatError = zod?.errors?.some((e) =>
            e.code === "invalid_string" ||
            /email|uuid|url|datetime|date|time|regex|ip|base64/i.test(e.message || "")
        );
        if (hasAjvFormatError || hasZodFormatError || (ajv?.accepts !== zod?.accepts)) {
            const fmtList = formatsFound.join(", ");
            const formatDetails = formatsFound
                .map((f) => {
                    const info = getFormatInfo(f);
                    return `${f} (Zod: ${info.zodSupport}, Ajv default: ${info.ajvDefault})`;
                })
                .join("; ");
            return {
                classification: "format-keyword",
                category: "format-keyword",
                explanation: `Schema specifies format(s) [${fmtList}]. In Ajv v8, formats are ignored unless 'ajv-formats' is loaded, whereas Zod can enforce semantic formats natively. Details: ${formatDetails}.`
            };
        }
    }

    // 2. Additional properties divergence
    const hasAjvAddPropError = ajv?.errors?.some((e) => e.keyword === "additionalProperties" || e.keyword === "unevaluatedProperties");
    const isObject = input !== null && typeof input === "object" && !Array.isArray(input);
    if (hasAjvAddPropError) {
        return {
            classification: "additional-properties",
            category: "additional-properties",
            explanation: "Ajv rejected input due to unrecognized properties under 'additionalProperties: false', while Zod handles unrecognized properties differently."
        };
    }
    if (isObject && schema && typeof schema === "object" && schema.properties) {
        const definedKeys = new Set(Object.keys(schema.properties));
        const inputKeys = Object.keys(input);
        const extraKeys = inputKeys.filter((k) => !definedKeys.has(k));
        if (extraKeys.length > 0) {
            return {
                classification: "additional-properties",
                category: "additional-properties",
                explanation: `Input contains properties not defined in schema (${extraKeys.join(", ")}). JSON Schema permits extra properties by default, whereas Zod .object() strips them unless passthrough() or strict() is configured.`
            };
        }
    }

    // 3. Optional vs Nullable / Required divergence
    const hasAjvRequiredError = ajv?.errors?.some((e) => e.keyword === "required");
    const hasZodRequiredOrNullError = zod?.errors?.some((e) =>
        /required|undefined|null/i.test(e.message || "")
    );
    if (hasAjvRequiredError || hasZodRequiredOrNullError) {
        return {
            classification: "optional-vs-nullable",
            category: "optional-vs-nullable",
            explanation: "Validation divergence regarding required or null values. In JSON Schema, fields are optional unless listed in 'required', whereas Zod requires fields unless chained with .optional() or .nullable()."
        };
    }

    // 4. Coercion divergence
    if (typeof input === "string" && (/^-?\d+(\.\d+)?$/.test(input) || input === "true" || input === "false")) {
        return {
            classification: "coercion",
            category: "coercion",
            explanation: "Input looks like a serialized primitive string. Ajv strictly validates types against JSON Schema, while Zod parsers or coercion rules may evaluate types differently."
        };
    }

    // 5. Primitive type mismatch
    const hasTypeError = ajv?.errors?.some((e) => e.keyword === "type") || zod?.errors?.some((e) => e.code === "invalid_type");
    if (hasTypeError) {
        return {
            classification: "type-mismatch",
            category: "type-mismatch",
            explanation: "Validators disagreed on basic primitive type validation."
        };
    }

    return {
        classification: "observed-mismatch",
        category: "observed-mismatch",
        explanation: "Observed validation divergence between Ajv and Zod for this input."
    };
}

export function compareSchema(schema, inputs, options = {}) {
    if (!(typeof schema === "boolean" || (typeof schema === "object" && schema !== null && !Array.isArray(schema)))) {
        throw new TypeError("Schema must be a JSON Schema object or boolean.");
    }
    if (options === null || typeof options !== "object" || Array.isArray(options)) {
        throw new TypeError("Options must be an object.");
    }
    const cases = normalizeCases(inputs);
    let validate;
    let zodSchema;
    let validator;
    let ajvFormatsLoaded = false;

    const formatsFound = typeof schema === "object" && schema !== null ? findSchemaFormats(schema) : [];

    try {
        const ajvSetup = createAjv(schema, options);
        validator = ajvSetup.validator;
        ajvFormatsLoaded = ajvSetup.ajvFormatsLoaded;
        validate = validator.compile(schema);
    } catch (error) {
        return {
            conversionSucceeded: false,
            totalInputs: cases.length,
            agreements: 0,
            mismatchCount: 0,
            results: [],
            mismatches: [],
            conversionError: { stage: "ajv-compilation", message: error.message }
        };
    }
    try {
        zodSchema = z.fromJSONSchema(schema, options.zod ?? {});
    } catch (error) {
        return {
            conversionSucceeded: false,
            totalInputs: cases.length,
            agreements: 0,
            mismatchCount: 0,
            results: [],
            mismatches: [],
            conversionError: { stage: "zod-conversion", message: error.message }
        };
    }

    const unsupportedFeatures = [];
    visitSchemas(schema, (current, path) => {
        for (const keyword of ["$dynamicRef", "$dynamicAnchor"]) {
            if (Object.hasOwn(current, keyword)) unsupportedFeatures.push({
                validator: "Zod", keyword,
                path: `${path}/${keyword}`,
                message: `Zod's JSON Schema importer does not implement ${keyword}; results involving this feature are observed behavior, not supported conversion.`
            });
        }
    });

    const results = cases.map(({ index, name, input }) => {
        const ajvAccepts = Boolean(validate(input));
        const ajvErrors = validate.errors ? validate.errors.map((error) => ({
            instancePath: error.instancePath,
            schemaPath: error.schemaPath,
            keyword: error.keyword,
            message: error.message,
            params: error.params
        })) : [];
        const zodResult = zodSchema.safeParse(input);
        const zodAccepts = zodResult.success;
        return {
            index, name, input,
            ajv: { accepts: ajvAccepts, errors: ajvErrors },
            zod: { accepts: zodAccepts, errors: zodAccepts ? [] : summarizeZodError(zodResult.error) },
            agrees: ajvAccepts === zodAccepts
        };
    });

    const mismatches = results.filter((result) => !result.agrees).map((result) => {
        const diagnosis = classifyMismatch({
            schema,
            input: result.input,
            ajv: result.ajv,
            zod: result.zod,
            unsupportedFeatures,
            formatsFound
        });
        return {
            ...result,
            classification: diagnosis.classification,
            category: diagnosis.category,
            explanation: diagnosis.explanation
        };
    });

    let formatNotices = undefined;
    let formatAnalysis = undefined;
    if (formatsFound.length > 0) {
        formatAnalysis = analyzeFormats(schema, { ajvFormatsInstalled: ajvFormatsLoaded });
        formatNotices = {
            formatsFound,
            ajvFormatsLoaded,
            message: ajvFormatsLoaded
                ? `Loaded ajv-formats plugin for format(s): ${formatsFound.join(", ")}.`
                : `Schema specifies format(s): ${formatsFound.join(", ")}. Without 'ajv-formats' installed, Ajv ignores format validation by default, which can cause divergences with Zod.`
        };
    }

    return {
        conversionSucceeded: true,
        totalInputs: cases.length,
        agreements: results.length - mismatches.length,
        mismatchCount: mismatches.length,
        results,
        mismatches,
        unsupportedFeatures,
        formatNotices,
        formatAnalysis
    };
}
