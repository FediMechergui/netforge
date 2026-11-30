/** Stable internal objective IDs remain independent of external exam blueprint names and versions. */
export type SecurityObjectiveFidelity = 'simulated' | 'conceptual' | 'manual-rubric';

export interface SecurityBlueprintReference {
  readonly provider: 'Cisco' | 'NIST' | 'MITRE';
  readonly reference: string;
  readonly version: string;
  readonly verifiedAt: string;
  readonly url: string;
}

export interface SecurityCourseObjective {
  readonly id: string;
  readonly text: string;
  readonly course: 'security-foundations';
  readonly lesson: string;
  readonly lab: string;
  readonly task: string;
  readonly prerequisites: readonly string[];
  readonly fidelity: SecurityObjectiveFidelity;
  readonly external?: SecurityBlueprintReference;
}

const objective = (
  id: string, text: string, lesson: string, lab: string, task: string,
  fidelity: SecurityObjectiveFidelity, prerequisites: readonly string[] = [],
): SecurityCourseObjective => ({ id, text, course: 'security-foundations', lesson, lab, task, fidelity, prerequisites });

const caseObjectives = (
  slug: string, lesson: string, lab: string, prerequisites: readonly string[] = [],
): readonly SecurityCourseObjective[] => [
  objective(`P4.SF.${slug}.finding`, 'State the finding supported by the case evidence.', lesson, lab, 'interpret', 'manual-rubric', prerequisites),
  objective(`P4.SF.${slug}.control`, 'Choose a proportionate control that preserves authorized use.', lesson, lab, 'control', 'manual-rubric', [`P4.SF.${slug}.finding`]),
  objective(`P4.SF.${slug}.evidence`, 'Name observable evidence that verifies the control worked.', lesson, lab, 'evidence', 'manual-rubric', [`P4.SF.${slug}.control`]),
];

export const SECURITY_FOUNDATIONS_OBJECTIVES: readonly SecurityCourseObjective[] = [
  ...caseObjectives('assets', 'security-foundations-01-assets', 'sec-assets'),
  ...caseObjectives('threats', 'security-foundations-02-threats', 'sec-threat-model', ['P4.SF.assets.finding']),
  objective('P4.SF.identity.model', 'Apply DAC, MAC, RBAC, and ABAC as independent gates in one access decision.', 'security-foundations-03-identity', 'sec-access-matrix', 'mac-policy', 'simulated', ['P4.SF.threats.finding']),
  objective('P4.SF.identity.read-up', 'Deny read-up access through MAC while DAC, RBAC, and ABAC would allow it.', 'security-foundations-03-identity', 'sec-access-matrix', 'read-up-denied', 'simulated', ['P4.SF.identity.model']),
  objective('P4.SF.identity.write-down', 'Deny write-down through MAC while the other selected policy gates permit it.', 'security-foundations-03-identity', 'sec-access-matrix', 'write-down-denied', 'simulated', ['P4.SF.identity.model']),
  objective('P4.SF.identity.role-allow', 'Permit a file operation for a subject with the required job role.', 'security-foundations-03-identity', 'sec-access-matrix', 'role-allowed', 'simulated', ['P4.SF.identity.model']),
  objective('P4.SF.identity.role-deny', 'Refuse a file operation when the subject lacks its required job role.', 'security-foundations-03-identity', 'sec-access-matrix', 'role-denied', 'simulated', ['P4.SF.identity.model']),
  objective('P4.SF.identity.attribute-allow', 'Permit access when subject attributes match the resource rule.', 'security-foundations-03-identity', 'sec-access-matrix', 'attribute-allowed', 'simulated', ['P4.SF.identity.model']),
  objective('P4.SF.identity.attribute-deny', 'Refuse access when a required subject attribute does not match.', 'security-foundations-03-identity', 'sec-access-matrix', 'attribute-denied', 'simulated', ['P4.SF.identity.model']),
  objective('P4.SF.host-hardening.allowlist', 'Allow the known service executable and block unapproved process starts.', 'security-foundations-04-host-hardening', 'sec-host-baseline', 'prevention', 'simulated', ['P4.SF.identity.model']),
  objective('P4.SF.host-hardening.containment', 'Find and quarantine an authored threat indicator without executing or deleting it.', 'security-foundations-04-host-hardening', 'sec-host-baseline', 'contain-indicator', 'simulated', ['P4.SF.host-hardening.allowlist']),
  objective('P4.SF.host-hardening.availability', 'Verify the approved service process and listener remain after controls are enabled.', 'security-foundations-04-host-hardening', 'sec-host-baseline', 'preserve-service', 'simulated', ['P4.SF.host-hardening.allowlist']),
  ...caseObjectives('malware', 'security-foundations-05-malware', 'sec-malware-patterns', ['P4.SF.host-hardening.containment']),
  ...caseObjectives('people', 'security-foundations-06-people', 'sec-social-engineering', ['P4.SF.identity.model']),
  ...caseObjectives('integrity', 'security-foundations-07-hashing', 'sec-integrity'),
  ...caseObjectives('keys', 'security-foundations-08-keys', 'sec-key-exchange', ['P4.SF.integrity.finding']),
  ...caseObjectives('certificates', 'security-foundations-09-certificates', 'sec-certificate-chain', ['P4.SF.keys.finding']),
  ...caseObjectives('tls', 'security-foundations-10-tls', 'sec-tls-handshake', ['P4.SF.certificates.finding']),
  ...caseObjectives('recovery', 'security-foundations-11-recovery', 'sec-recover-workstation', ['P4.SF.host-hardening.containment']),
  ...caseObjectives('triage', 'security-foundations-12-triage', 'sec-first-incident', ['P4.SF.recovery.finding']),
];
