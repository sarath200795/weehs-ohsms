import type { ModuleSchema, SchemaChange } from '@weehs/domain'

// Shapes shared by the schema editor and its server actions.
//
// Separate from actions.ts because a 'use server' module may only export async
// functions — exporting a plain object from one fails the build.

export interface SchemaEditorState {
  readonly stage: 'editing' | 'reviewed' | 'published'
  /** Blocking problems and consequences of the proposed edit. */
  readonly changes: readonly SchemaChange[]
  /** Structural problems with the schema itself, reported as blocked changes. */
  readonly structural: readonly SchemaChange[]
  readonly publishable: boolean
  readonly message: string | null
  readonly publishedVersion: number | null
}

export const EMPTY_EDITOR_STATE: SchemaEditorState = {
  stage: 'editing',
  changes: [],
  structural: [],
  publishable: false,
  message: null,
  publishedVersion: null,
}

/** Serialise a draft for transport through a form field. */
export const encodeDraft = (schema: ModuleSchema): string => JSON.stringify(schema)
