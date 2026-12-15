// Stockage sur disque, sans base de données :
//   <donnees>/<client>/<id>/questionnaire.md   le fichier de questions, tel que publié
//                           meta.json          état, date limite, empreinte du jeton, charte
//                           reponses.json      réponses, enregistrées au fil de l'eau
//                           fichiers/          images et logo
// Le jeton n'est jamais stocké, seulement son empreinte SHA-256.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile, copyFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { lire, nomImageValide } from './format.mjs';

export const RE_ID = /^[a-f0-9]{16}$/;
export const RE_CLIENT = /^[a-z0-9][a-z0-9-]{0,40}$/;
const RE_COULEUR = /^#[0-9a-fA-F]{6}$/;
const JOUR = 86_400_000;

export const empreinte = (jeton) => createHash('sha256').update(String(jeton)).digest();

export function jetonValide(jeton, empreinteHex) {
  if (typeof jeton !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(jeton)) return false;
  return timingSafeEqual(empreinte(jeton), Buffer.from(empreinteHex, 'hex'));
}

async function ecrireAtomique(chemin, contenu) {
  const tmp = `${chemin}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, contenu, { mode: 0o600 });
  await rename(tmp, chemin);
}
const lireJson = async (chemin) => JSON.parse(await readFile(chemin, 'utf8'));

export class Stockage {
  constructor(racine) { this.racine = racine; }

  /** Dossier d'un questionnaire, ou null. L'identifiant seul ne donne accès à rien. */
  async dossier(id) {
    if (!RE_ID.test(id ?? '')) return null;
    if (!existsSync(this.racine)) return null;
    for (const client of await readdir(this.racine)) {
      const d = join(this.racine, client, id);
      if (RE_CLIENT.test(client) && existsSync(join(d, 'meta.json'))) return d;
    }
    return null;
  }

  async meta(id) {
    const d = await this.dossier(id);
    return d ? lireJson(join(d, 'meta.json')) : null;
  }

  /**
   * Ouvre un questionnaire avec son jeton. Renvoie null si l'identifiant ou le jeton est
   * faux (même réponse dans les deux cas), sinon { dossier, meta, etat } où etat vaut
   * ouvert, termine ou clos (date passée ou lien coupé).
   */
  async ouvrir(id, jeton, maintenant = Date.now()) {
    const d = await this.dossier(id);
    if (!d) return null;
    const meta = await lireJson(join(d, 'meta.json'));
    if (!jetonValide(jeton, meta.jetonEmpreinte)) return null;
    let etat = meta.etat;
    if (etat === 'coupe' || (etat === 'ouvert' && maintenant > Date.parse(meta.expire))) etat = 'clos';
    return { dossier: d, meta, etat };
  }

  async reponses(dossier) {
    const f = join(dossier, 'reponses.json');
    return existsSync(f) ? lireJson(f) : {};
  }
  async ecrireReponses(dossier, reponses) {
    await ecrireAtomique(join(dossier, 'reponses.json'), JSON.stringify(reponses, null, 2));
  }
  async ecrireMeta(dossier, meta) {
    await ecrireAtomique(join(dossier, 'meta.json'), JSON.stringify(meta, null, 2));
  }

  /**
   * Publie un questionnaire : copie le fichier, ses images et le logo, crée le jeton.
   * Renvoie { id, jeton } ; le jeton n'est connu qu'à ce moment.
   */
  async publier({ fichier, client, jours = 15, charte = null, tutoiement = false, maintenant = Date.now() }) {
    if (!RE_CLIENT.test(client ?? '')) throw new Error('Nom de client invalide : minuscules, chiffres et tirets.');
    if (!(Number.isInteger(jours) && jours >= 1 && jours <= 90)) throw new Error('Durée invalide : de 1 à 90 jours.');
    const md = await readFile(fichier, 'utf8');
    const doc = lire(md);
    if (!doc.questions.length) throw new Error('Aucune question trouvée dans le fichier.');
    const images = [...new Set(doc.questions.flatMap((q) => q.images.map((i) => i.fichier)))];
    for (const nom of images) {
      if (!nomImageValide(nom)) throw new Error(`Nom d'image refusé : ${nom} (png, jpg, webp ou gif, sans dossier).`);
      if (!existsSync(join(dirname(fichier), nom))) throw new Error(`Image introuvable : ${nom}`);
    }
    const ch = verifierCharte(charte?.contenu ?? null);
    if (ch.logo && !existsSync(join(charte.dossier, ch.logo))) throw new Error(`Logo introuvable : ${ch.logo}`);

    const id = randomBytes(8).toString('hex');
    const jeton = randomBytes(32).toString('base64url');
    const d = join(this.racine, client, id);
    await mkdir(join(d, 'fichiers'), { recursive: true, mode: 0o700 });
    await writeFile(join(d, 'questionnaire.md'), md, { mode: 0o600 });
    const copier = async (de, vers) => { await copyFile(de, vers); await chmod(vers, 0o600); };
    for (const nom of images) await copier(join(dirname(fichier), nom), join(d, 'fichiers', nom));
    if (ch.logo) await copier(join(charte.dossier, ch.logo), join(d, 'fichiers', ch.logo));
    await this.ecrireMeta(d, {
      id, client, titre: doc.titre, etat: 'ouvert',
      creeLe: new Date(maintenant).toISOString(),
      expire: new Date(maintenant + jours * JOUR).toISOString(),
      jetonEmpreinte: empreinte(jeton).toString('hex'),
      charte: ch,
      tutoiement: tutoiement === true,
    });
    await this.ecrireReponses(d, {});
    return { id, jeton };
  }

  async liste() {
    if (!existsSync(this.racine)) return [];
    const tout = [];
    for (const client of await readdir(this.racine)) {
      if (!RE_CLIENT.test(client)) continue;
      for (const id of await readdir(join(this.racine, client))) {
        const f = join(this.racine, client, id, 'meta.json');
        if (RE_ID.test(id) && existsSync(f)) tout.push(await lireJson(f));
      }
    }
    return tout.sort((a, b) => a.creeLe.localeCompare(b.creeLe));
  }

  /** Efface ce qui est clos depuis plus de `jours` jours. Renvoie les métadonnées effacées. */
  async purger(jours = 30, maintenant = Date.now()) {
    const effaces = [];
    for (const m of await this.liste()) {
      const fin = m.etat === 'termine' ? m.termineLe : m.etat === 'coupe' ? m.coupeLe : m.expire;
      const clos = m.etat !== 'ouvert' || maintenant > Date.parse(m.expire);
      if (clos && maintenant - Date.parse(fin) > jours * JOUR) {
        await rm(join(this.racine, m.client, m.id), { recursive: true, force: true });
        effaces.push(m);
      }
    }
    return effaces;
  }
}

export function verifierCharte(c) {
  const defaut = { nom: '', logo: null, couleurs: { fond: '#FFFFFF', texte: '#222222', accent: '#555555' } };
  if (!c) return defaut;
  const couleurs = { ...defaut.couleurs };
  for (const k of ['fond', 'texte', 'accent']) {
    if (c.couleurs?.[k] !== undefined) {
      if (!RE_COULEUR.test(c.couleurs[k])) throw new Error(`Couleur « ${k} » invalide : format #RRVVBB attendu.`);
      couleurs[k] = c.couleurs[k];
    }
  }
  if (c.logo != null && !nomImageValide(c.logo)) throw new Error('Nom de logo refusé.');
  return { nom: String(c.nom ?? '').slice(0, 80), logo: c.logo ?? null, couleurs };
}
