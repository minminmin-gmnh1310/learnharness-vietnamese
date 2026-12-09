/** The native common practice pose fields, shared unchanged by plugin poses. */
import { Type, type Static } from "typebox";

export const practiceProblemInputSchema = Type.Object({
	statement: Type.String({
		description:
			"REQUIRED — the problem as the learner sees it (markdown + LaTeX). Must be self-contained and " +
			"solvable from the session's material. NEVER announces the target proposition.",
	}),
	mode: Type.Union([Type.Literal("recall"), Type.Literal("discrimination"), Type.Literal("composition")], {
		description: "REQUIRED — the demand mode: recall, discrimination, or composition (bare words, no quotes).",
	}),
	target: Type.Optional(
		Type.Array(Type.String(), {
			minItems: 1,
			description:
				"The proposition id(s) this problem exercises, from the session context's [id] list — include when " +
				"the material is in the map; OMIT entirely when it is not (a topic session poses untagged problems). " +
				"Names are normalized to ids at the seam; an unknown proposition is rejected.",
		}),
	),
	modelSolution: Type.String({
		description: "REQUIRED — the full solution, moves in order, committed BEFORE the learner sees the problem. This IS the reveal — conclude shows it verbatim; never re-author it.",
	}),
});

export const PRACTICE_QUESTION_FORMATS = ["compute", "condition_trap", "compare_distinguish", "what_if"] as const;
export const PRACTICE_SCAFFOLD_LEVELS = [100, 70, 30, 0] as const;
export const PRACTICE_TRANSFER_LEVELS = [1, 2, 3, 4, 5, 6] as const;
const patternTag = Type.String({ pattern: "^[a-z0-9]+(?:_[a-z0-9]+)*$", maxLength: 80 });

/** Internal tags are native-only. Plugin problem contracts stay unchanged. */
export const practicePedagogySchema = Type.Object({
	patternTag: Type.Optional(patternTag),
	questionFormat: Type.Optional(Type.Union([Type.Literal("compute"), Type.Literal("condition_trap"), Type.Literal("compare_distinguish"), Type.Literal("what_if")])),
	scaffoldLevel: Type.Optional(Type.Union([Type.Literal(100), Type.Literal(70), Type.Literal(30), Type.Literal(0)])),
	transferLevel: Type.Optional(Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3), Type.Literal(4), Type.Literal(5), Type.Literal(6)])),
	availablePatterns: Type.Optional(Type.Array(patternTag, { minItems: 2, maxItems: 16, uniqueItems: true,
		description: "Distinct pattern tags supported by the current material when multiple patterns are known." })),
});

export type PracticePedagogy = Static<typeof practicePedagogySchema>;
