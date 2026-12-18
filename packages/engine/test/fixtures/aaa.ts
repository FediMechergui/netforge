/** Disposable lab accounts. The second login is deliberately rejected by AUTH. */
export const AAA_LOGINS = [
  {from: 'DESK', lines: ['ssh -l observer 10.41.1.1', 'Read41', 'enable', 'exit']},
  {from: 'DESK', lines: ['ssh -l recovery 10.41.1.1', 'Rescue41']},
] as const;
