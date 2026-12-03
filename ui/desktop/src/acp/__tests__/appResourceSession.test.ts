import { beforeEach, expect, it, vi } from 'vitest';
import { createAppResourceSession } from '../appResourceSession';
import { readMcpAppResource } from '../mcp-apps';
import { acpDeleteSession, acpNewAppSession } from '../sessions';

vi.mock('../mcp-apps', () => ({ readMcpAppResource: vi.fn() }));
vi.mock('../sessions', () => ({
  acpDeleteSession: vi.fn(),
  acpNewAppSession: vi.fn(),
}));
vi.mock('../../utils/workingDir', () => ({ getEffectiveWorkingDir: async () => '/workspace' }));

beforeEach(() => vi.resetAllMocks());

it('replaces a failed connection and reads only from the selected extension', async () => {
  const ui = 'ui://dashboard/main';
  const snapshot = 'dashboard://me/snapshot';
  const html = { uri: ui, mimeType: 'text/html;profile=mcp-app', text: '<html></html>' };
  const json = { uri: snapshot, mimeType: 'application/json', text: '{}' };
  vi.mocked(acpNewAppSession).mockResolvedValueOnce('old').mockResolvedValueOnce('new');
  vi.mocked(acpDeleteSession).mockResolvedValue(undefined);
  vi.mocked(readMcpAppResource)
    .mockResolvedValueOnce(html)
    .mockRejectedValueOnce(new Error('Server went away'))
    .mockResolvedValueOnce(json);

  const runtime = createAppResourceSession('dashboarddemo');
  await expect(runtime.read(ui)).resolves.toEqual(html);
  await expect(runtime.read(snapshot)).rejects.toThrow('Server went away');
  expect(acpDeleteSession).toHaveBeenCalledWith('old');
  await expect(runtime.read(snapshot)).resolves.toEqual(json);
  expect(vi.mocked(readMcpAppResource).mock.calls).toEqual([
    ['old', 'dashboarddemo', ui],
    ['old', 'dashboarddemo', snapshot],
    ['new', 'dashboarddemo', snapshot],
  ]);
  await runtime.close();
  expect(acpDeleteSession).toHaveBeenLastCalledWith('new');
  await expect(runtime.read(snapshot)).rejects.toThrow('closed');
});
