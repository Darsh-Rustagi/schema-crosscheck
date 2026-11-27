import { FORMAT_CATALOG, getFormatInfo } from "./formats.js";

function getValidPrimitive(schema) {
    if (!schema || typeof schema !== "object") return "valid_string";
    if (schema.const !== undefined) return schema.const;
    if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];

    const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;

    if (type === "string") {
        if (schema.format) {
            const info = getFormatInfo(schema.format);
            if (info && info.exampleValid !== undefined) return info.exampleValid;
        }
        let str = "valid_text";
        if (typeof schema.minLength === "number" && str.length < schema.minLength) {
            str = str.padEnd(schema.minLength, "x");
        }
        if (typeof schema.maxLength === "number" && str.length > schema.maxLength) {
            str = str.slice(0, schema.maxLength);
        }
        return str;
    }

    if (type === "integer") {
        let val = 42;
        if (typeof schema.minimum === "number") val = Math.max(val, schema.minimum);
        if (typeof schema.exclusiveMinimum === "number") val = Math.max(val, schema.exclusiveMinimum + 1);
        if (typeof schema.maximum === "number") val = Math.min(val, schema.maximum);
        if (typeof schema.exclusiveMaximum === "number") val = Math.min(val, schema.exclusiveMaximum - 1);
        return Math.floor(val);
    }

    if (type === "number") {
        let val = 3.14;
        if (typeof schema.minimum === "number") val = Math.max(val, schema.minimum);
        if (typeof schema.exclusiveMinimum === "number") val = Math.max(val, schema.exclusiveMinimum + 0.1);
        if (typeof schema.maximum === "number") val = Math.min(val, schema.maximum);
        if (typeof schema.exclusiveMaximum === "number") val = Math.min(val, schema.exclusiveMaximum - 0.1);
        return val;
    }

    if (type === "boolean") {
        return true;
    }

    if (type === "null") {
        return null;
    }

    if (type === "array") {
        const itemVal = schema.items ? getValidPrimitive(schema.items) : "item";
        const count = Math.max(schema.minItems || 1, 1);
        return Array(count).fill(itemVal);
    }

    if (type === "object" || schema.properties) {
        const obj = {};
        const props = schema.properties || {};
        for (const [key, propSchema] of Object.entries(props)) {
            obj[key] = getValidPrimitive(propSchema);
        }
        return obj;
    }

    return "sample";
}

export function generateCases(schema, options = {}) {
    if (!(typeof schema === "boolean" || (typeof schema === "object" && schema !== null && !Array.isArray(schema)))) {
        throw new TypeError("Schema must be a JSON Schema object or boolean.");
    }

    const { maxCases = 30, includeInvalid = true } = options;
    const cases = [];

    function addCase(name, input) {
        if (cases.length >= maxCases) return;
        cases.push({ name, input });
    }

    if (typeof schema === "boolean") {
        if (schema) {
            addCase("valid object input", {});
            addCase("valid string input", "test");
            addCase("valid number input", 123);
        } else {
            addCase("rejected object input", {});
            addCase("rejected string input", "test");
        }
        return cases;
    }

    const primaryType = Array.isArray(schema.type) ? schema.type[0] : schema.type;

    // 1. Valid full baseline
    const fullValid = getValidPrimitive(schema);
    addCase("valid baseline input", fullValid);

    // 2. Minimal valid input for objects with required properties
    if ((primaryType === "object" || schema.properties) && fullValid && typeof fullValid === "object" && !Array.isArray(fullValid)) {
        const req = Array.isArray(schema.required) ? schema.required : [];
        if (req.length > 0 && req.length < Object.keys(schema.properties || {}).length) {
            const minValid = {};
            for (const key of req) {
                if (key in fullValid) minValid[key] = fullValid[key];
            }
            addCase("valid minimal input (required fields only)", minValid);
        }
    }

    if (!includeInvalid) return cases;

    // 3. Top-level type mismatch
    if (primaryType === "object" || schema.properties) {
        addCase("invalid top-level primitive: string", "not-an-object");
        addCase("invalid top-level primitive: number", 123);
        addCase("invalid top-level primitive: array", [1, 2, 3]);
        addCase("invalid top-level primitive: null", null);
    } else if (primaryType === "array") {
        addCase("invalid top-level: object", {});
        addCase("invalid top-level: string", "not-an-array");
        addCase("invalid top-level: number", 123);
    } else if (primaryType === "string") {
        addCase("invalid top-level: number", 999);
        addCase("invalid top-level: boolean", true);
        addCase("invalid top-level: object", {});
    } else if (primaryType === "number" || primaryType === "integer") {
        addCase("invalid top-level: string", "not-a-number");
        addCase("invalid top-level: boolean", true);
        addCase("invalid top-level: array", []);
    } else if (primaryType === "boolean") {
        addCase("invalid top-level: string", "true");
        addCase("invalid top-level: number", 1);
    }

    // 4. Object property-level checks
    if ((primaryType === "object" || schema.properties) && typeof fullValid === "object" && fullValid !== null) {
        const props = schema.properties || {};
        const req = new Set(Array.isArray(schema.required) ? schema.required : []);

        // Missing required property
        for (const reqKey of req) {
            if (cases.length >= maxCases) break;
            const missingOne = { ...fullValid };
            delete missingOne[reqKey];
            addCase(`missing required field: ${reqKey}`, missingOne);
        }

        // Invalid types for properties
        for (const [key, propSchema] of Object.entries(props)) {
            if (cases.length >= maxCases) break;
            if (!propSchema || typeof propSchema !== "object") continue;

            const pType = propSchema.type;
            if (pType === "string") {
                const copy = { ...fullValid, [key]: 12345 };
                addCase(`wrong property type for '${key}': number instead of string`, copy);
            } else if (pType === "number" || pType === "integer") {
                const copy = { ...fullValid, [key]: "not-a-number" };
                addCase(`wrong property type for '${key}': string instead of number`, copy);
            } else if (pType === "boolean") {
                const copy = { ...fullValid, [key]: "not-a-boolean" };
                addCase(`wrong property type for '${key}': string instead of boolean`, copy);
            } else if (pType === "array") {
                const copy = { ...fullValid, [key]: "not-an-array" };
                addCase(`wrong property type for '${key}': string instead of array`, copy);
            }

            // Boundary constraints
            if (typeof propSchema.minLength === "number" && propSchema.minLength > 0) {
                const shortVal = "".padStart(propSchema.minLength - 1, "a");
                const copy = { ...fullValid, [key]: shortVal };
                addCase(`constraint violation on '${key}': minLength ${propSchema.minLength}`, copy);
            }
            if (typeof propSchema.maxLength === "number") {
                const longVal = "".padStart(propSchema.maxLength + 5, "a");
                const copy = { ...fullValid, [key]: longVal };
                addCase(`constraint violation on '${key}': maxLength ${propSchema.maxLength}`, copy);
            }
            if (typeof propSchema.minimum === "number") {
                const copy = { ...fullValid, [key]: propSchema.minimum - 10 };
                addCase(`constraint violation on '${key}': minimum ${propSchema.minimum}`, copy);
            }
            if (typeof propSchema.maximum === "number") {
                const copy = { ...fullValid, [key]: propSchema.maximum + 10 };
                addCase(`constraint violation on '${key}': maximum ${propSchema.maximum}`, copy);
            }

            // Format constraints
            if (propSchema.format) {
                const info = getFormatInfo(propSchema.format);
                if (info && info.exampleInvalid !== undefined) {
                    const copy = { ...fullValid, [key]: info.exampleInvalid };
                    addCase(`format violation on '${key}': invalid ${propSchema.format}`, copy);
                }
            }

            // Enum constraints
            if (Array.isArray(propSchema.enum)) {
                const copy = { ...fullValid, [key]: "__invalid_enum_val__" };
                addCase(`enum violation on '${key}'`, copy);
            }
        }

        // Additional properties violation
        if (schema.additionalProperties === false) {
            const extra = { ...fullValid, __disallowed_extra_field__: "extra_val" };
            addCase("additional properties disallowed: unexpected field present", extra);
        }
    }

    // Top-level constraint checks for non-object
    if (primaryType === "string") {
        if (schema.format) {
            const info = getFormatInfo(schema.format);
            if (info && info.exampleInvalid !== undefined) {
                addCase(`invalid format: ${schema.format}`, info.exampleInvalid);
            }
        }
        if (typeof schema.minLength === "number" && schema.minLength > 0) {
            addCase(`constraint violation: minLength ${schema.minLength}`, "".padStart(schema.minLength - 1, "a"));
        }
        if (typeof schema.maxLength === "number") {
            addCase(`constraint violation: maxLength ${schema.maxLength}`, "".padStart(schema.maxLength + 5, "a"));
        }
    }

    if (primaryType === "number" || primaryType === "integer") {
        if (typeof schema.minimum === "number") {
            addCase(`constraint violation: minimum ${schema.minimum}`, schema.minimum - 1);
        }
        if (typeof schema.maximum === "number") {
            addCase(`constraint violation: maximum ${schema.maximum}`, schema.maximum + 1);
        }
    }

    return cases;
}
