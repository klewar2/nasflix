/** Au-delà, on rend la main : le téléchargement peut encore démarrer (disques du NAS en veille). */
const START_TIMEOUT_MS = 120_000;

let downloadCount = 0;

/**
 * Lance un téléchargement direct (NAS/Jellyfin) et attend que le serveur commence à répondre.
 *
 * Aucun événement ne signale à la page qu'un téléchargement démarre : une requête témoin identique
 * part en parallèle, abandonnée dès l'arrivée de ses en-têtes. Le téléchargement passe par une
 * iframe car lancé depuis la page, il ferait annuler la requête témoin par Firefox.
 *
 * @param fields présents → formulaire POST (la liste des épisodes d'une saison est trop longue pour une URL)
 * @param onError le serveur a renvoyé une page au lieu d'un fichier
 */
export async function startDirectDownload(
  url: string,
  { fields, onError }: { fields?: Record<string, string>; onError: () => void },
): Promise<void> {
  // Une iframe http dans une page https serait bloquée : navigation classique, sans attente
  const mixedContent = window.location.protocol === 'https:' && url.startsWith('http:');
  if (mixedContent) {
    if (fields) submitForm(url, fields);
    else window.location.assign(url);
    return;
  }

  // Une iframe par téléchargement, laissée en place : la réutiliser ou la retirer pourrait l'interrompre
  const iframe = document.createElement('iframe');
  iframe.hidden = true;
  iframe.name = `download-${++downloadCount}`;
  iframe.addEventListener('load', () => {
    // Document accessible = about:blank initial ; un fichier, lui, ne déclenche jamais « load »
    if (iframe.contentDocument) return;
    iframe.remove();
    onError();
  });
  if (!fields) iframe.src = url;
  document.body.append(iframe);
  if (fields) submitForm(url, fields, iframe.name);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), START_TIMEOUT_MS);
  try {
    await fetch(url, {
      // « cors » et surtout pas « no-cors » : DSM n'autorisant pas notre origine, la requête est rejetée
      // dès les en-têtes. En no-cors, Firefox lirait le zip entier (ORB) avant de rendre la main.
      mode: 'cors',
      cache: 'no-store',
      signal: controller.signal,
      ...(fields ? { method: 'POST', body: new URLSearchParams(fields) } : {}),
    });
  } catch {
    // Cas normal : en-têtes reçus puis refus CORS (ou délai dépassé). Dans tous les cas, fin de l'attente
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

function submitForm(url: string, fields: Record<string, string>, target = '') {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = url;
  form.target = target;
  for (const [name, value] of Object.entries(fields)) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
  form.remove();
}
