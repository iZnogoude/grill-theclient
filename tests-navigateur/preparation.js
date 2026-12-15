import { rm, mkdir } from 'node:fs/promises';
import { DONNEES } from '../playwright.config.js';
export default async () => { await rm(DONNEES, { recursive: true, force: true }); await mkdir(DONNEES, { recursive: true }); };
