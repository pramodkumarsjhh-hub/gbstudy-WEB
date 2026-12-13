// Phase 0 TDD Specification for Firestore Security Rules
// Verifies that all 12 Dirty Dozen adversarial payloads evaluate to PERMISSION_DENIED.

export interface SecurityTestCase {
  id: number;
  name: string;
  collection: 'apps' | 'config' | 'sliders' | 'messages' | 'admins';
  operation: 'create' | 'update' | 'delete' | 'list';
  actor: 'anonymous' | 'standard_user' | 'unverified_email_spoof' | 'primary_admin';
  expected: 'PERMISSION_DENIED';
  rationale: string;
}

export const DIRTY_DOZEN_TESTS: SecurityTestCase[] = [
  {
    id: 1,
    name: 'Unauthenticated App Create',
    collection: 'apps',
    operation: 'create',
    actor: 'anonymous',
    expected: 'PERMISSION_DENIED',
    rationale: 'Writes require authenticated verified admin.',
  },
  {
    id: 2,
    name: 'Non-Admin User App Create',
    collection: 'apps',
    operation: 'create',
    actor: 'standard_user',
    expected: 'PERMISSION_DENIED',
    rationale: 'Standard signed-in users fail isAdmin().',
  },
  {
    id: 3,
    name: 'Unverified Email Admin Spoof',
    collection: 'apps',
    operation: 'create',
    actor: 'unverified_email_spoof',
    expected: 'PERMISSION_DENIED',
    rationale: 'email_verified == true is mandatory.',
  },
  {
    id: 4,
    name: 'Shadow Ghost Field Injection',
    collection: 'apps',
    operation: 'create',
    actor: 'primary_admin',
    expected: 'PERMISSION_DENIED',
    rationale: 'keys().hasOnly(...) rejects unmodeled fields.',
  },
  {
    id: 5,
    name: 'Self-Assigned Admin Escalation',
    collection: 'admins',
    operation: 'create',
    actor: 'standard_user',
    expected: 'PERMISSION_DENIED',
    rationale: 'Only primary admin can write /admins/{uid}.',
  },
  {
    id: 6,
    name: 'Oversized String / Value Poisoning',
    collection: 'apps',
    operation: 'create',
    actor: 'primary_admin',
    expected: 'PERMISSION_DENIED',
    rationale: 'All string fields enforce max size limits.',
  },
  {
    id: 7,
    name: 'Client Timestamp Forgery',
    collection: 'config',
    operation: 'update',
    actor: 'primary_admin',
    expected: 'PERMISSION_DENIED',
    rationale: 'updatedAt must equal request.time.',
  },
  {
    id: 8,
    name: 'Author UID Spoofing',
    collection: 'sliders',
    operation: 'create',
    actor: 'primary_admin',
    expected: 'PERMISSION_DENIED',
    rationale: 'updatedBy must equal request.auth.uid.',
  },
  {
    id: 9,
    name: 'Immutable created_at Mutation',
    collection: 'apps',
    operation: 'update',
    actor: 'primary_admin',
    expected: 'PERMISSION_DENIED',
    rationale: 'created_at cannot differ from existing().created_at.',
  },
  {
    id: 10,
    name: 'Permanent Platform Deletion Attempt',
    collection: 'apps',
    operation: 'delete',
    actor: 'primary_admin',
    expected: 'PERMISSION_DENIED',
    rationale: 'Platforms are permanent (allow delete: if false).',
  },
  {
    id: 11,
    name: 'Pinned Permanent Message Tamper',
    collection: 'messages',
    operation: 'delete',
    actor: 'primary_admin',
    expected: 'PERMISSION_DENIED',
    rationale: 'Pinned permanent notice cannot be updated or deleted.',
  },
  {
    id: 12,
    name: 'Unfiltered Inactive App Listing',
    collection: 'apps',
    operation: 'list',
    actor: 'anonymous',
    expected: 'PERMISSION_DENIED',
    rationale: 'allow list requires resource.data.is_active == true for non-admins.',
  },
];
