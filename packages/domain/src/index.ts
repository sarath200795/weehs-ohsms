export * from './base'
export * from './rbac'
export * from './action'
export * from './modules'
export * from './site'
export * from './site-import'
export * from './key-custody'
export * from './membership'
export * from './schema'
export * from './schema-defaults'
export * from './schema-partial'
export * from './workflow'
export * from './incident'
export * from './equipment'
export * from './risk'
export * from './cctv'
export * from './drill'
export * from './committee'
export * from './audit-finding'
export * from './document'
export * from './training'
export * from './audit-trail'

// Each module's schema file, alongside its domain file above.
//
// Both are needed: the domain file holds the collection name and the rules, the schema
// file holds the field definitions and the module id. The two were briefly bridged by
// per-module files in apps/web that reached into packages/domain/src by relative path —
// registering both here is what let those be deleted.
export * from './schemas/cctv'
export * from './schemas/committee'
export * from './schemas/document'
export * from './schemas/drill'
export * from './schemas/training'
export * from './schemas/internal-audit'
export * from './rca'
export * from './analytics'
export * from './qr'
