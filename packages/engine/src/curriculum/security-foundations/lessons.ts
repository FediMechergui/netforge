import type { CourseModule } from '../../contracts/curriculum.js';

export const SECURITY_FOUNDATIONS_MODULES: readonly CourseModule[] = [
  {
    id: 'security-foundations-risk-and-access',
    title: 'Risk, trust, and access',
    summary: 'Identify valuable assets, describe threats without overclaiming, and apply access rules that match the need.',
    lessons: [
      {
        id: 'security-foundations-01-assets', title: 'Map an asset and its trust boundary',
        outcome: 'Identify a valuable asset, the boundary around it, the impact of misuse, and a control that preserves authorized use.',
        theory: '', lab: 'sec-assets', estimatedMinutes: 14, topic: 'Asset and impact analysis',
      },
      {
        id: 'security-foundations-02-threats', title: 'Separate threats, weaknesses, and controls',
        outcome: 'Distinguish a threat actor, a weakness, an event, its impact, and a proportionate layered control.',
        theory: '', lab: 'sec-threat-model', estimatedMinutes: 18, topic: 'Threat modeling',
      },
      {
        id: 'security-foundations-03-identity', title: 'Compare DAC, MAC, RBAC, and ABAC',
        outcome: 'Apply discretionary permissions, classification labels, job roles, and subject attributes together; verify both permitted access and policy-specific denials.',
        theory: '', lab: 'sec-access-matrix', estimatedMinutes: 18, topic: 'Identity and access control',
      },
    ],
  },
  {
    id: 'security-foundations-endpoint-defense',
    title: 'Endpoint defense',
    summary: 'Reduce exposed program behavior, interpret safe threat indicators, and retain the service the host exists to provide.',
    lessons: [
      {
        id: 'security-foundations-04-host-hardening', title: 'Harden a host without stopping its service',
        outcome: 'Enable an application allowlist and endpoint protection, quarantine an inert indicator, and verify an approved service remains available.',
        theory: '', lab: 'sec-host-baseline', estimatedMinutes: 20, topic: 'Host hardening',
      },
      {
        id: 'security-foundations-05-malware', title: 'Recognize propagation and recovery clues',
        outcome: 'Classify an authored fixture from its process and file evidence, contain it safely, and verify service health.',
        theory: '', lab: 'sec-malware-patterns', estimatedMinutes: 18, topic: 'Malware patterns',
      },
    ],
  },
  {
    id: 'security-foundations-people-and-integrity',
    title: 'People and evidence integrity',
    summary: 'Respond to deceptive requests safely and use cryptographic evidence to detect changed data.',
    lessons: [
      {
        id: 'security-foundations-06-people', title: 'Respond to a suspicious request safely',
        outcome: 'Verify an unusual credential request using a trusted channel and preserve the message for reporting.',
        theory: '', lab: 'sec-social-engineering', estimatedMinutes: 16, topic: 'Social engineering',
      },
      {
        id: 'security-foundations-07-hashing', title: 'Detect altered evidence',
        outcome: 'Use a trusted digest and signature result to distinguish an unchanged artifact from an altered copy.',
        theory: '', lab: 'sec-integrity', estimatedMinutes: 18, topic: 'Integrity and signatures',
      },
    ],
  },
  {
    id: 'security-foundations-cryptographic-trust',
    title: 'Cryptographic trust',
    summary: 'Follow a protected key exchange and validate the identity and lifetime checks that make an encrypted session trustworthy.',
    lessons: [
      {
        id: 'security-foundations-08-keys', title: 'Reconstruct a safe key exchange',
        outcome: 'Explain how authenticated public-key exchange derives a shared symmetric session key without sending private key material.',
        theory: '', lab: 'sec-key-exchange', estimatedMinutes: 18, topic: 'Symmetric and asymmetric keys',
      },
      {
        id: 'security-foundations-09-certificates', title: 'Validate a certificate chain',
        outcome: 'Validate issuer signatures, service identity, validity time, and revocation before trusting a certificate.',
        theory: '', lab: 'sec-certificate-chain', estimatedMinutes: 20, topic: 'Certificates and trust',
      },
      {
        id: 'security-foundations-10-tls', title: 'Diagnose an authenticated TLS session',
        outcome: 'Separate protocol negotiation, peer identity, and encrypted application data when diagnosing a TLS failure.',
        theory: '', lab: 'sec-tls-handshake', estimatedMinutes: 20, topic: 'TLS session security',
      },
    ],
  },
  {
    id: 'security-foundations-response-and-recovery',
    title: 'Response and recovery',
    summary: 'Contain proportionately, restore from trusted sources, preserve an ordered timeline, and state uncertainty honestly.',
    lessons: [
      {
        id: 'security-foundations-11-recovery', title: 'Recover a workstation without losing evidence',
        outcome: 'Contain a compromised workstation, preserve evidence, and restore service from a verified clean state.',
        theory: '', lab: 'sec-recover-workstation', estimatedMinutes: 20, topic: 'Resilience and recovery',
      },
      {
        id: 'security-foundations-12-triage', title: 'Triage and report a small incident',
        outcome: 'Build a defensible incident timeline, contain proportionately, and distinguish facts from attribution guesses.',
        theory: '', lab: 'sec-first-incident', estimatedMinutes: 22, topic: 'Incident triage',
      },
    ],
  },
];
