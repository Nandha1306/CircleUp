import { expect, it } from 'vitest';
// JavaScript is shared with the plain-Node stop command.
// @ts-expect-error The runtime helper deliberately needs no TypeScript loader.
import { cleanupTargets, owns } from '../scripts/local/cleanup.mjs';

const directory = '/acceptance';
const state = { directory, pid: 123, instance: 'fixture', container: 'circleup-local-gateway-abcd',
  projectName: 'circleup-acceptance', ports: { dashboard: 25175 } };
const container = (id: string, project: string, owner: string) => ({
  Id: id, Name: '/' + id, Config: { Labels: {
    'com.docker.compose.project': project, 'circleup.local.directory': owner,
  } },
});

it('selects only the recorded gateway and owned Compose resources, excluding the shared environment', () => {
  const gateway = container(state.container, '', directory);
  expect(cleanupTargets(state, directory, [gateway,
    container('acceptance-db', state.projectName, directory),
    container('shared-db', 'circleup-local-app', '/older'),
  ])).toEqual([state.container, 'acceptance-db']);
});

it('fails closed on a project collision, wrong checkout, invalid record or missing ownership label', () => {
  expect(() => cleanupTargets(state, directory, [container('db', state.projectName, '/older')]))
    .toThrow('ownership');
  expect(() => cleanupTargets(state, '/another', [])).toThrow('Invalid');
  expect(() => cleanupTargets({ ...state, projectName: undefined }, directory, [])).toThrow('Invalid');
  expect(() => cleanupTargets(state, directory, [container(state.container, '', '')])).toThrow('ownership');
});

it('keeps using resources made before ownership labels, whatever the drive letter case', () => {
  const old = { Id: 'old-db', Name: '/old-db', Config: { Labels: { 'com.docker.compose.project': state.projectName } } };
  expect(cleanupTargets(state, directory, [old])).toEqual(['old-db']);
  expect(owns({ 'circleup.local.directory': 'D:\\circleup' }, 'd:\\circleup')).toBe(true);
  expect(owns({ 'circleup.local.directory': '/older' }, directory)).toBe(false);
});

it('allows cleanup after provisioning fails before the gateway exists, without deleting volumes', () => {
  expect(cleanupTargets({ ...state, container: null }, directory,
    [container('acceptance-db', state.projectName, directory)])).toEqual(['acceptance-db']);
});
