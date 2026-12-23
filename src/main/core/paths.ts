import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

let root = '';

/** The game folder. It mirrors .minecraft, so Forge's own installers can work in it. */
export const paths = {
  get root() {
    return root;
  },
  get versions() {
    return join(root, 'versions');
  },
  get libraries() {
    return join(root, 'libraries');
  },
  get assets() {
    return join(root, 'assets');
  },
  get natives() {
    return join(root, 'natives');
  },
  get runtimes() {
    return join(root, 'runtimes');
  },
  get instances() {
    return join(root, 'instances');
  },
  get servers() {
    return join(root, 'servers');
  },
  get cache() {
    return join(root, 'cache');
  },
  versionJson: (id: string) => join(root, 'versions', id, `${id}.json`),
  versionJar: (id: string) => join(root, 'versions', id, `${id}.jar`),
  serverJar: (id: string) => join(root, 'versions', id, `${id}-server.jar`),
};

export async function setRoot(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  root = dir;
}
