import { readMcpAppResource } from './mcp-apps';
import { acpDeleteSession, acpNewAppSession } from './sessions';
import { getEffectiveWorkingDir } from '../utils/workingDir';

export async function openAppSession() {
  return acpNewAppSession(await getEffectiveWorkingDir());
}

export async function deleteAppSession(sessionId: string) {
  try {
    await acpDeleteSession(sessionId);
  } catch (error) {
    console.warn('Failed to release MCP Apps session', error);
  }
}

export function createAppResourceSession(extensionName: string) {
  let connection: Promise<string> | undefined;
  let closed = false;

  let releasing = Promise.resolve();

  return {
    async read(uri: string) {
      if (closed) throw new Error('MCP Apps session closed');
      const current = (connection ??= releasing.then(() => {
        if (closed) throw new Error('MCP Apps session closed');
        return openAppSession();
      }));
      try {
        return await readMcpAppResource(await current, extensionName, uri);
      } catch (error) {
        if (connection === current) {
          connection = undefined;
          releasing = current.then(deleteAppSession, () => undefined);
          await releasing;
        }
        throw error;
      }
    },
    async close() {
      closed = true;
      const previous = connection;
      connection = undefined;
      await previous?.then(deleteAppSession, () => undefined);
      await releasing;
    },
  };
}
