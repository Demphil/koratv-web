import { readFile } from 'node:fs/promises';
export async function readInformationDemand(filename, now = Date.now()) {
  try {
    const bytes = await readFile(filename);
    if (bytes.length > 32768) throw Error('INFORMATION_DEMAND_LIMIT');
    const value = JSON.parse(bytes.toString('utf8'));
    if (value.version !== 1 || !Array.isArray(value.matches) || value.matches.length > 64) throw Error('INVALID_INFORMATION_DEMAND');
    return value.matches.filter(row => typeof row.id === 'string' && row.id.length <= 250 && Number.isFinite(row.expiresAt) && row.expiresAt > now && row.expiresAt <= now + 31 * 60000);
  } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
