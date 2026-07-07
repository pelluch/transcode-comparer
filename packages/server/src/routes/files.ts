import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { FileEntry, FilesResponse } from '@tc/shared';

const VIDEO_EXTS = new Set([
  '.mkv', '.mp4', '.mov', '.avi', '.ts', '.m2ts', '.mts', '.webm',
  '.wmv', '.flv', '.mpg', '.mpeg', '.vob', '.m4v', '.y4m', '.ogv',
]);

export async function filesRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { dir?: string } }>('/api/files', async (req, reply) => {
    const dir = path.resolve(req.query.dir ?? os.homedir());
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch (err: any) {
      return reply.code(400).send({ error: `cannot read directory: ${err.message}` });
    }
    const entries: FileEntry[] = [];
    for (const name of names) {
      if (name.startsWith('.')) continue;
      // Jellyfin/Plex preview-thumbnail folders — noise in a media library
      if (name.endsWith('.trickplay')) continue;
      const full = path.join(dir, name);
      try {
        const st = await fs.stat(full);
        const isDir = st.isDirectory();
        const ext = path.extname(name).toLowerCase();
        const isVideo = !isDir && VIDEO_EXTS.has(ext);
        if (!isDir && !isVideo) continue;
        entries.push({ name, path: full, isDir, sizeBytes: isDir ? null : st.size, isVideo });
      } catch {
        // broken symlink etc. — skip
      }
    }
    entries.sort((a, b) =>
      a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1,
    );
    const parent = path.dirname(dir);
    const res: FilesResponse = {
      dir,
      parent: parent === dir ? null : parent,
      entries,
    };
    return res;
  });
}
