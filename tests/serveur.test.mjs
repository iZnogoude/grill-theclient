import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { creerServeur } from '../serveur.mjs';
import { Stockage } from '../lib/stockage.mjs';

const EXEMPLES = fileURLToPath(new URL('../exemples/', import.meta.url));
const JOUR = 86_400_000;

let dossier, serveur, base, stockage, A, B;
let maintenant = Date.parse('2026-12-15T10:00:00Z');

async function appel(chemin, corps, entetes = {}) {
  const r = await fetch(base + chemin, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...entetes }, body: JSON.stringify(corps),
  });
  const type = r.headers.get('content-type') ?? '';
  return { code: r.status, corps: type.startsWith('application/json') ? await r.json() : Buffer.from(await r.arrayBuffer()), r };
}

async function publier(client, jours = 15) {
  return stockage.publier({
    fichier: join(EXEMPLES, 'exemple.md'), client, jours, maintenant,
    charte: { dossier: EXEMPLES, contenu: JSON.parse(await readFile(join(EXEMPLES, 'charte.json'), 'utf8')) },
  });
}

before(async () => {
  dossier = await mkdtemp(join(tmpdir(), 'questionnaire-'));
  stockage = new Stockage(dossier);
  // chaque test reçoit une adresse « propre » pour ne pas épuiser la limite des autres
  serveur = creerServeur({ donnees: dossier, confianceProxy: true, horloge: () => maintenant });
  await new Promise((ok) => serveur.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${serveur.address().port}`;
  A = await publier('client-a');
  B = await publier('client-b');
});
after(async () => { serveur.close(); await rm(dossier, { recursive: true, force: true }); });

describe('cloisonnement entre clients (premier test, décision du 15/12)', () => {
  test('le jeton de A ouvre A', async () => {
    const r = await appel('/api/ouvrir', { id: A.id, jeton: A.jeton });
    assert.equal(r.code, 200);
    assert.equal(r.corps.questionnaire.questions.length, 4);
  });

  test('le jeton de A ne lit pas B', async () => {
    const r = await appel('/api/ouvrir', { id: B.id, jeton: A.jeton });
    assert.equal(r.code, 404);
    assert.equal(r.corps.questionnaire, undefined);
  });

  test("le jeton de A n'écrit pas dans B", async () => {
    const r = await appel('/api/repondre', { id: B.id, jeton: A.jeton, question: 'q1', reponse: { texte: 'intrusion' } });
    assert.equal(r.code, 404);
    assert.deepEqual(await stockage.reponses(join(dossier, 'client-b', B.id)), {});
  });

  test("le jeton de A ne termine pas B et ne lit pas ses images", async () => {
    assert.equal((await appel('/api/terminer', { id: B.id, jeton: A.jeton })).code, 404);
    assert.equal((await appel('/api/fichier', { id: B.id, jeton: A.jeton, nom: 'maquette.png' })).code, 404);
    assert.equal((await stockage.meta(B.id)).etat, 'ouvert');
  });

  test('identifiant faux et jeton faux donnent la même réponse', async () => {
    const r1 = await appel('/api/ouvrir', { id: 'ffffffffffffffff', jeton: A.jeton });
    const r2 = await appel('/api/ouvrir', { id: A.id, jeton: 'x'.repeat(43) });
    assert.deepEqual([r1.code, r1.corps], [r2.code, r2.corps]);
  });

  test("la racine et la page n'exposent aucune liste", async () => {
    const page = await (await fetch(base + '/')).text();
    assert.doesNotMatch(page, new RegExp(`${A.id}|${B.id}|client-a|client-b`));
  });

  test('le jeton n\'est pas stocké en clair', async () => {
    const meta = await readFile(join(dossier, 'client-a', A.id, 'meta.json'), 'utf8');
    assert.doesNotMatch(meta, new RegExp(A.jeton));
  });
});

describe('réponses', () => {
  test('enregistre une réponse, filtre les choix inconnus et tronque le texte', async () => {
    const r = await appel('/api/repondre', {
      id: A.id, jeton: A.jeton, question: 'q1',
      reponse: { texte: 'x'.repeat(20_000), choix: ['Le dessin en perspective', 'Choix inventé'], statut: 'pirate' },
    });
    assert.equal(r.code, 200);
    const o = await appel('/api/ouvrir', { id: A.id, jeton: A.jeton });
    const q1 = o.corps.reponses.q1;
    assert.deepEqual(q1.choix, ['Le dessin en perspective']);
    assert.equal(q1.texte.length, 10_000);
    assert.equal(q1.statut, null);
  });

  test('refuse deux choix sur une question à choix unique', async () => {
    const r = await appel('/api/repondre', { id: A.id, jeton: A.jeton, question: 'q2', reponse: { choix: ['Oui, discrète', 'Non'] } });
    assert.equal(r.code, 400);
    assert.equal(r.corps.erreur, 'choix');
    const un = await appel('/api/repondre', { id: A.id, jeton: A.jeton, question: 'q2', reponse: { choix: ['Non'] } });
    assert.equal(un.code, 200);
  });

  test('le tutoiement choisi à la publication est transmis à la page', async () => {
    assert.equal((await appel('/api/ouvrir', { id: A.id, jeton: A.jeton })).corps.tutoiement, false);
    const T = await stockage.publier({ fichier: join(EXEMPLES, 'exemple.md'), client: 'client-tu', maintenant, tutoiement: true });
    assert.equal((await appel('/api/ouvrir', { id: T.id, jeton: T.jeton })).corps.tutoiement, true);
  });

  test('refuse une question inconnue', async () => {
    assert.equal((await appel('/api/repondre', { id: A.id, jeton: A.jeton, question: 'q99', reponse: {} })).code, 400);
  });

  test('des réponses simultanées ne s\'écrasent pas', async () => {
    await Promise.all(['q2', 'q3', 'q4'].map((q) =>
      appel('/api/repondre', { id: A.id, jeton: A.jeton, question: q, reponse: { texte: q } })));
    const o = await appel('/api/ouvrir', { id: A.id, jeton: A.jeton });
    assert.deepEqual(['q2', 'q3', 'q4'].map((q) => o.corps.reponses[q].texte), ['q2', 'q3', 'q4']);
  });

  test('sert une image du questionnaire, pas un autre fichier', async () => {
    const img = await appel('/api/fichier', { id: A.id, jeton: A.jeton, nom: 'maquette.png' });
    assert.equal(img.code, 200);
    assert.equal(img.r.headers.get('content-type'), 'image/png');
    for (const nom of ['meta.json', '../meta.json', 'reponses.json', 'inconnue.png']) {
      assert.equal((await appel('/api/fichier', { id: A.id, jeton: A.jeton, nom })).code, 404, nom);
    }
  });

  test('refuse un corps qui n\'est pas du JSON ou trop gros', async () => {
    const r = await fetch(base + '/api/ouvrir', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' });
    assert.equal(r.status, 415);
    const gros = await appel('/api/ouvrir', { id: A.id, jeton: A.jeton, bourrage: 'x'.repeat(70_000) });
    assert.equal(gros.code, 413);
  });
});

describe('date limite et clôture', () => {
  test('passée la date, le lien est clos', async () => {
    const C = await publier('client-c', 2);
    maintenant += 3 * JOUR;
    try {
      const r = await appel('/api/ouvrir', { id: C.id, jeton: C.jeton });
      assert.equal(r.code, 410);
      assert.equal(r.corps.questionnaire, undefined);
      assert.equal((await appel('/api/repondre', { id: C.id, jeton: C.jeton, question: 'q1', reponse: { texte: 'tard' } })).code, 409);
    } finally { maintenant -= 3 * JOUR; }
  });

  test('un lien coupé est clos', async () => {
    const D = await publier('client-d');
    const meta = await stockage.meta(D.id);
    await stockage.ecrireMeta(join(dossier, 'client-d', D.id), { ...meta, etat: 'coupe', coupeLe: new Date(maintenant).toISOString() });
    assert.equal((await appel('/api/ouvrir', { id: D.id, jeton: D.jeton })).code, 410);
  });

  test('« J\'ai terminé » fige le questionnaire, qui reste lisible', async () => {
    const E = await publier('client-e');
    assert.equal((await appel('/api/terminer', { id: E.id, jeton: E.jeton })).code, 200);
    const o = await appel('/api/ouvrir', { id: E.id, jeton: E.jeton });
    assert.equal(o.code, 200);
    assert.equal(o.corps.etat, 'termine');
    assert.equal((await appel('/api/repondre', { id: E.id, jeton: E.jeton, question: 'q1', reponse: { texte: 'après' } })).code, 409);
    assert.equal((await appel('/api/terminer', { id: E.id, jeton: E.jeton })).code, 409);
  });

  test('la purge efface ce qui est clos depuis plus de 30 jours, rien d\'autre', async () => {
    const F = await publier('client-f', 1);
    const effaces = await stockage.purger(30, maintenant + 32 * JOUR);
    assert.ok(effaces.some((m) => m.id === F.id));
    assert.equal(await stockage.meta(F.id), null);
    const restants = await stockage.liste();
    assert.ok(restants.length > 0, 'les questionnaires récents restent');
  });
});

describe('protections', () => {
  test('en-têtes de sécurité et noindex sur la page', async () => {
    const r = await fetch(`${base}/q/${A.id}`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(await (await fetch(base + '/robots.txt')).text(), 'User-agent: *\nDisallow: /\n');
  });

  test('HEAD répond comme GET, sans corps', async () => {
    const r = await fetch(`${base}/q/${A.id}`, { method: 'HEAD' });
    assert.equal(r.status, 200);
    assert.equal((await r.text()).length, 0);
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
  });

  test('bloque une adresse après 20 jetons faux en 10 minutes', async () => {
    const ip = { 'X-Real-IP': '203.0.113.9' };
    for (let i = 0; i < 20; i++) await appel('/api/ouvrir', { id: A.id, jeton: 'y'.repeat(43) }, ip);
    const bloque = await appel('/api/ouvrir', { id: A.id, jeton: A.jeton }, ip);
    assert.equal(bloque.code, 429, 'même le bon jeton est refusé pendant le blocage');
    const autre = await appel('/api/ouvrir', { id: A.id, jeton: A.jeton }, { 'X-Real-IP': '203.0.113.10' });
    assert.equal(autre.code, 200, 'une autre adresse n\'est pas touchée');
  });

  test('les fichiers de données ne sont lisibles que par leur propriétaire', async () => {
    const d = join(dossier, 'client-a', A.id);
    for (const f of [...await readdir(d), ...(await readdir(join(d, 'fichiers'))).map((x) => join('fichiers', x))]) {
      const s = await stat(join(d, f));
      assert.equal(s.mode & 0o077, 0, f);
    }
  });
});

describe('notification ntfy', () => {
  test('le titre accentué arrive intact, et le jeton dans l\'en-tête', async () => {
    const { createServer } = await import('node:http');
    const recu = [];
    const faux = createServer((req, res) => {
      let corps = '';
      req.on('data', (c) => { corps += c; });
      req.on('end', () => { recu.push({ url: req.url, entetes: req.headers, corps }); res.end('{}'); });
    });
    await new Promise((ok) => faux.listen(0, '127.0.0.1', ok));
    const ici = creerServeur({ donnees: dossier, horloge: () => maintenant,
      ntfy: { url: `http://127.0.0.1:${faux.address().port}/notif-questions`, jeton: 'jeton-essai' } });
    await new Promise((ok) => ici.listen(0, '127.0.0.1', ok));
    try {
      const N = await publier('client-ntfy');
      const r = await fetch(`http://127.0.0.1:${ici.address().port}/api/terminer`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: N.id, jeton: N.jeton }),
      });
      assert.equal(r.status, 200);
      for (let i = 0; i < 50 && !recu.length; i++) await new Promise((ok) => setTimeout(ok, 20));
      assert.equal(recu.length, 1);
      const u = new URL(recu[0].url, 'http://x');
      assert.equal(u.pathname, '/notif-questions');
      assert.equal(u.searchParams.get('title'), 'Questionnaire terminé');
      assert.equal(recu[0].entetes.authorization, 'Bearer jeton-essai');
      assert.ok(Object.values(recu[0].entetes).every((v) => /^[\x20-\x7e]*$/.test(String(v))), 'en-têtes en ASCII seulement');
      assert.match(recu[0].corps, /client-ntfy a terminé « Votre futur site/);
    } finally { ici.close(); faux.close(); }
  });
});
