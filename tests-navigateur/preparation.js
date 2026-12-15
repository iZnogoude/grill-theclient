import { rm, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DONNEES } from '../playwright.config.js';
// Vide le dossier sans le supprimer : il peut être monté dans un conteneur.
export default async () => {
  await mkdir(DONNEES, { recursive: true });
  for (const f of await readdir(DONNEES)) await rm(join(DONNEES, f), { recursive: true, force: true });
};
