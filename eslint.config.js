import { defineConfig } from "eslint/config"
import { SourceCode } from "eslint"
import ts from "typescript"
import tseslint from "typescript-eslint"

export default defineConfig([
  { ignores: ["dist/**", "vendor/**", ".cache/**", ".venv/**"] },
  {
    files: ["**/*.{js,jsx,cjs,mjs,ts,tsx,cts,mts}"],
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "error" },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { project: "./tsconfig.json", tsconfigRootDir: import.meta.dirname },
    },
    plugins: {
      "@typescript-eslint": tseslint.plugin,
      local: {
        rules: {
          "no-unsafe-jsdoc-types": {
            create(context) {
              const code = context.sourceCode
              if (!(code instanceof SourceCode)) return {}
              if (!/\.[cm]?jsx?$/.test(context.filename)) return {}
              return {
                Program() {
                  const file = ts.createSourceFile(context.filename, code.text, ts.ScriptTarget.Latest, true)
                  /** @type {Set<ts.Node>} */
                  const visited = new Set()
                  /** @param {ts.Node} node @param {string} message */
                  function report(node, message) {
                    const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file))
                    context.report({ loc: { line: line + 1, column: character }, message })
                  }
                  /** @param {ts.Node} node */
                  function visit(node) {
                    if (visited.has(node)) return
                    visited.add(node)
                    if (node.kind === ts.SyntaxKind.AnyKeyword || ts.isJSDocAllType(node)) {
                      report(node, "Use a checked type instead of JSDoc any.")
                    }
                    if (ts.isParenthesizedExpression(node)) {
                      const tag = ts.getJSDocTypeTag(node)
                      if (tag) report(tag, "Validate the value instead of casting it with JSDoc.")
                    }
                    for (const doc of ts.getJSDocCommentsAndTags(node)) visit(doc)
                    ts.forEachChild(node, visit)
                  }
                  visit(file)
                },
              }
            },
          },
        },
      },
    },
    rules: {
      "@typescript-eslint/consistent-type-assertions": ["error", { assertionStyle: "never" }],
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unsafe-function-type": "error",
      "@typescript-eslint/ban-ts-comment": ["error", {
        "ts-expect-error": true, "ts-ignore": true, "ts-nocheck": true,
      }],
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-floating-promises": ["error", { ignoreVoid: false, checkThenables: true }],
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "local/no-unsafe-jsdoc-types": "error",
      "no-ternary": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector: "ThrowStatement",
          message: "Return a typed failure or handle the invalid state instead of throwing.",
        },
        {
          selector: "TSAsExpression[typeAnnotation.typeName.name='const'], TSTypeAssertion[typeAnnotation.typeName.name='const']",
          message: "Use an explicit type annotation instead of a const assertion.",
        },
        {
          selector: "VariableDeclarator[definite=true], PropertyDefinition[definite=true]",
          message: "Initialize the value instead of asserting definite assignment.",
        },
      ],
    },
  },
])
