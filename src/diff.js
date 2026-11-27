import { compareSchema } from "./compare.js";
import { generateCases } from "./generate.js";

function getStructuralDifferences(oldSchema, newSchema) {
    const diffs = [];
    if (typeof oldSchema !== "object" || oldSchema === null || typeof newSchema !== "object" || newSchema === null) {
        if (oldSchema !== newSchema) {
            diffs.push(`Schema definition changed: ${JSON.stringify(oldSchema)} -> ${JSON.stringify(newSchema)}`);
        }
        return diffs;
    }

    // Compare types
    if (oldSchema.type !== newSchema.type) {
        diffs.push(`Type changed: '${oldSchema.type}' -> '${newSchema.type}'`);
    }

    // Compare properties
    const oldProps = Object.keys(oldSchema.properties || {});
    const newProps = Object.keys(newSchema.properties || {});
    const addedProps = newProps.filter((p) => !oldProps.includes(p));
    const removedProps = oldProps.filter((p) => !newProps.includes(p));
    const modifiedProps = oldProps.filter((p) =>
        newProps.includes(p) && JSON.stringify(oldSchema.properties[p]) !== JSON.stringify(newSchema.properties[p])
    );
    if (addedProps.length > 0) diffs.push(`Added properties: [${addedProps.join(", ")}]`);
    if (removedProps.length > 0) diffs.push(`Removed properties: [${removedProps.join(", ")}]`);
    if (modifiedProps.length > 0) diffs.push(`Modified properties: [${modifiedProps.join(", ")}]`);

    // Compare required
    const oldReq = Array.isArray(oldSchema.required) ? oldSchema.required : [];
    const newReq = Array.isArray(newSchema.required) ? newSchema.required : [];
    const addedReq = newReq.filter((r) => !oldReq.includes(r));
    const removedReq = oldReq.filter((r) => !newReq.includes(r));
    if (addedReq.length > 0) diffs.push(`Added required fields: [${addedReq.join(", ")}]`);
    if (removedReq.length > 0) diffs.push(`Removed required fields: [${removedReq.join(", ")}]`);

    // Compare formats
    if (oldSchema.format !== newSchema.format) {
        diffs.push(`Format changed: '${oldSchema.format || "none"}' -> '${newSchema.format || "none"}'`);
    }

    return diffs;
}

export function diffSchemas(oldSchema, newSchema, cases = null, options = {}) {
    let testCases = cases;
    if (!Array.isArray(testCases) || testCases.length === 0) {
        const oldCases = generateCases(oldSchema, { maxCases: 15 });
        const newCases = generateCases(newSchema, { maxCases: 15 });
        // Deduplicate cases by stringified input
        const seen = new Set();
        testCases = [];
        for (const item of [...newCases, ...oldCases]) {
            const key = JSON.stringify(item.input);
            if (!seen.has(key)) {
                seen.add(key);
                testCases.push(item);
            }
        }
    }

    const oldReport = compareSchema(oldSchema, testCases, options);
    const newReport = compareSchema(newSchema, testCases, options);

    if (!oldReport.conversionSucceeded || !newReport.conversionSucceeded) {
        return {
            diffSucceeded: false,
            error: oldReport.conversionError || newReport.conversionError,
            oldReport,
            newReport
        };
    }

    const regressions = [];
    const resolutions = [];
    const persistentMismatches = [];
    const behaviorChanges = [];
    const stableAgreements = [];

    const oldResultsMap = new Map(oldReport.results.map((r) => [r.index, r]));

    for (const newResult of newReport.results) {
        const oldResult = oldResultsMap.get(newResult.index);
        const inputDesc = {
            name: newResult.name,
            input: newResult.input,
            old: oldResult ? { agrees: oldResult.agrees, ajv: oldResult.ajv.accepts, zod: oldResult.zod.accepts } : null,
            new: { agrees: newResult.agrees, ajv: newResult.ajv.accepts, zod: newResult.zod.accepts }
        };

        if (oldResult) {
            if (oldResult.agrees && !newResult.agrees) {
                // REGRESSION: validators previously agreed, now they disagree
                const mismatchInfo = newReport.mismatches.find((m) => m.index === newResult.index);
                regressions.push({
                    ...inputDesc,
                    category: mismatchInfo?.category || "observed-mismatch",
                    explanation: mismatchInfo?.explanation || "Validators diverged in the new schema version."
                });
            } else if (!oldResult.agrees && newResult.agrees) {
                // RESOLUTION: validators previously disagreed, now they agree
                resolutions.push(inputDesc);
            } else if (!oldResult.agrees && !newResult.agrees) {
                // PERSISTENT MISMATCH
                persistentMismatches.push(inputDesc);
            } else {
                // Both agree, check if validation outcome changed
                if (oldResult.ajv.accepts !== newResult.ajv.accepts) {
                    behaviorChanges.push({
                        ...inputDesc,
                        change: newResult.ajv.accepts ? "loosened (now accepted)" : "tightened (now rejected)"
                    });
                } else {
                    stableAgreements.push(inputDesc);
                }
            }
        } else {
            if (!newResult.agrees) {
                regressions.push({
                    ...inputDesc,
                    category: "new-mismatch",
                    explanation: "Validator disagreement on new test input."
                });
            } else {
                stableAgreements.push(inputDesc);
            }
        }
    }

    const structuralDiff = getStructuralDifferences(oldSchema, newSchema);

    return {
        diffSucceeded: true,
        hasRegressions: regressions.length > 0,
        totalInputs: testCases.length,
        regressionCount: regressions.length,
        resolutionCount: resolutions.length,
        persistentMismatchCount: persistentMismatches.length,
        behaviorChangeCount: behaviorChanges.length,
        stableAgreementCount: stableAgreements.length,
        regressions,
        resolutions,
        persistentMismatches,
        behaviorChanges,
        structuralDiff,
        oldSummary: {
            agreements: oldReport.agreements,
            mismatches: oldReport.mismatchCount
        },
        newSummary: {
            agreements: newReport.agreements,
            mismatches: newReport.mismatchCount
        }
    };
}
