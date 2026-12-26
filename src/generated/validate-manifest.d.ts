/** One rule of src/manifest-schema.source.json that a manifest breaks. */
export interface SchemaError {
  /** The rule's JSON Schema keyword, such as `type` or `pattern`. */
  keyword: string;
  /** JSON Pointer to the value that broke the rule. */
  instancePath: string;
  /** Details that depend on the keyword, such as `missingProperty`. */
  params: Record<string, unknown>;
  /** ajv's own wording, used when the schema has no `errorMessage`. */
  message: string;
  /** The value that broke the rule. */
  data: unknown;
  /** The part of the schema that holds the rule. */
  parentSchema: {
    /** What to tell the user when a rule here is broken. */
    errorMessage?: string;
    /** Set on a field that older manifests may have and wspace ignores. */
    deprecated?: boolean;
    /** Known fields, including those that wspace no longer has. */
    properties?: Record<string, { removed?: boolean }>;
  };
}

/** validate checks a parsed manifest and leaves what is wrong in `errors`. */
export declare const validate: {
  (manifest: unknown): boolean;
  errors: SchemaError[] | null;
};
