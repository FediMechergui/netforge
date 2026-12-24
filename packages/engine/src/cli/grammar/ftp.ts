import type { CommandSpec } from '../../contracts/cli.js';
import { choiceArg, HOST_ONLY, ipv4Arg, wordArg } from './core-exec.js';

export const FTP_HANDLERS = Object.freeze({
  ftpService: 'ftp.service', ftpAccount: 'ftp.account', ftpTransfer: 'ftp.transfer',
});
const user = wordArg('Simulated account name', {pattern: '[A-Za-z0-9_.-]{1,48}', maxLength: 48});
const password = wordArg('Disposable training password visible in simulated packets', {maxLength: 64});
const server = ipv4Arg('FTP server IPv4 address');
const file = wordArg('A flat file name', {maxLength: 255});
const base = {mode: 'user-exec', privilege: 15, grammars: HOST_ONLY, since: 'P4', objectives: ['P4.ND.transfer.service','P4.ND.transfer.download']} as const;
const serve = {...base, requiresAnyProcess: ['ftp-server']} as const;
const client = {...base, requiresAnyProcess: ['ftp-client'], handler: FTP_HANDLERS.ftpTransfer} as const;

export const FTP_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  {...serve, path: ['service','ftp','<state>'], args: {state: choiceArg('Service state', ['on','off'])},
    handler: FTP_HANDLERS.ftpService, help: 'Enable or disable passive FTP'},
  {...serve, path: ['ftp-user','<user>','<password>','<access>'],
    args: {user, password, access: choiceArg('Access to the server files', ['read','write'])},
    handler: FTP_HANDLERS.ftpAccount, help: 'Set a simulated FTP account with read or read/write access'},
  {...serve, path: ['ftp-revoke','<user>'], args: {user}, fixedArgs: {revoke: 'yes'},
    handler: FTP_HANDLERS.ftpAccount, help: 'Remove a simulated FTP account'},
  {...client, path: ['ftp','list','<server>','<user>','<password>'], args: {server, user, password},
    fixedArgs: {op: 'list'}, help: 'List files on a simulated FTP server'},
  {...client, path: ['ftp','get','<server>','<user>','<password>','<remote>','<local>'],
    args: {server, user, password, remote: file, local: file}, fixedArgs: {op: 'get'}, help: 'Download a file using passive FTP'},
  {...client, path: ['ftp','put','<server>','<user>','<password>','<local>','<remote>'],
    args: {server, user, password, remote: file, local: file}, fixedArgs: {op: 'put'}, help: 'Upload a file using passive FTP'},
]);
