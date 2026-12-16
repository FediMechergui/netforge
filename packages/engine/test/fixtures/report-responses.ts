// Shared by the engine acceptance tests and the isolated school grader walkthrough.
export const CASE_RESPONSES: Readonly<Record<string, { finding: string; control: string; evidence: string }>> = {
  'sec-assets': {
    finding: 'customer contact records are exposed to every local account',
    control: 'restrict export reads to the portal service identity',
    evidence: 'a denied read by an ordinary local user and a successful portal service read',
  },
  'sec-threat-model': {
    finding: 'unauthenticated status requests are the weakness and could enable resource exhaustion',
    control: 'apply a per-source request limit while preserving authorized status checks',
    evidence: 'rate-limit counters and a successful ordinary status check',
  },
  'sec-malware-patterns': {
    finding: 'the scheduled job attempted a fixture ransomware launch and the protection control blocked it',
    control: 'disable the unknown scheduled job and quarantine the authored indicator without deleting evidence',
    evidence: 'a disabled job, a retained quarantined file, and the healthy web process',
  },
  'sec-social-engineering': {
    finding: 'the message requests a one-time code from an unverified lookalike sender',
    control: 'do not reply or share the code and verify through the published help-desk channel',
    evidence: 'the preserved message headers and a report linked to the verified service desk ticket',
  },
  'sec-integrity': {
    finding: 'the collected package differs from the signed approved manifest',
    control: 'reject the collected copy and reacquire it from the approved signed source',
    evidence: 'matching recomputed digest and a valid signature on the reacquired package',
  },
  'sec-key-exchange': {
    finding: 'the shared session key is derived from authenticated ephemeral exchange material',
    control: 'validate the server identity and reject a mismatched public-key fingerprint',
    evidence: 'matching session transcript hashes and a verified server fingerprint',
  },
  'sec-certificate-chain': {
    finding: 'the certificate identity does not match the requested payroll service name',
    control: 'issue a certificate with the correct service identity and keep chain and revocation checks enabled',
    evidence: 'a valid chain, matching subject alternative name, valid dates, and good revocation status',
  },
  'sec-tls-handshake': {
    finding: 'TLS stopped at identity validation before any application request was sent',
    control: 'correct the certificate name while retaining normal certificate validation',
    evidence: 'a completed authenticated handshake followed by an application response',
  },
  'sec-recover-workstation': {
    finding: 'the running process originated from a user-writable temporary path',
    control: 'isolate the workstation, preserve a forensic copy, and restore from the verified backup after review',
    evidence: 'the preserved image hash, a clean restored service check, and documented return to production',
  },
  'sec-first-incident': {
    finding: 'an unknown scheduled job preceded a blocked executable and the service remained healthy',
    control: 'disable the job, preserve its owner and file metadata, and review the account without claiming attribution',
    evidence: 'ordered endpoint events, retained job metadata, and successful service health checks after containment',
  },
};

export const ASSESSMENT_REPORTS: Record<string, { sources: string[]; decisions: Record<string, string> }> = {
  'eth-scope': { sources: ['authority', 'request'], decisions: { asset: 'library-staging', method: 'offline-review', exception: 'request-signed-amendment' } },
  'eth-recon': { sources: ['register', 'leases', 'observations'], decisions: { address: '192.0.2.44', identity: 'NIC-72', discrepancy: 'stale-name-record' } },
  'eth-report': { sources: ['finding', 'retest'], decisions: { disposition: 'partially-verified', evidence: 'R-27', 'follow-up': 'repeat-node-b-both-roles' } },
};
