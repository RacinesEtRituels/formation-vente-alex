const page = document.querySelector<HTMLElement>('[data-withdrawal-endpoint]');
if (page) {
  const form = document.querySelector<HTMLFormElement>('#withdrawal-form')!;
  const entry = document.querySelector<HTMLElement>('#withdrawal-entry')!;
  const review = document.querySelector<HTMLElement>('#withdrawal-review')!;
  const success = document.querySelector<HTMLElement>('#withdrawal-success')!;
  const confirm = document.querySelector<HTMLButtonElement>('#withdrawal-confirm')!;
  const edit = document.querySelector<HTMLButtonElement>('#withdrawal-edit')!;
  const error = document.querySelector<HTMLElement>('#withdrawal-error')!;
  const download = document.querySelector<HTMLAnchorElement>('#withdrawal-download')!;
  let declaration: Record<string, string> | null = null;
  let serialised = '';
  let requestId = '';
  let sending = false;
  let requiresEdit = false;
  let downloadUrl: string | null = null;

  const showError = (message: string) => {
    error.textContent = message;
    error.hidden = false;
    error.focus();
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const data = new FormData(form);
    const next = Object.fromEntries(['firstName', 'lastName', 'email', 'contractDetails']
      .map((key) => [key, String(data.get(key) ?? '').trim().normalize('NFC')]));
    for (const key of ['firstName', 'lastName', 'email', 'contractDetails']) {
      if (!next[key]) {
        const field = form.elements.namedItem(key) as HTMLInputElement | HTMLTextAreaElement;
        field.value = ''; form.reportValidity(); return;
      }
    }
    requiresEdit = false;
    confirm.disabled = false;
    const nextSerialised = JSON.stringify(next);
    if (!requestId || serialised !== nextSerialised) {
      requestId = crypto.randomUUID();
      serialised = nextSerialised;
    }
    declaration = next;
    document.querySelector('#review-name')!.textContent = `${next.firstName} ${next.lastName}`;
    document.querySelector('#review-email')!.textContent = next.email;
    document.querySelector('#review-contract')!.textContent = next.contractDetails;
    error.hidden = true;
    entry.hidden = true;
    review.hidden = false;
    document.querySelector<HTMLElement>('#withdrawal-review-title')!.focus();
  });

  edit.addEventListener('click', () => {
    if (sending) return;
    review.hidden = true;
    entry.hidden = false;
    document.querySelector<HTMLInputElement>('#withdrawal-first-name')!.focus();
  });

  confirm.addEventListener('click', async () => {
    if (sending || !declaration) return;
    sending = true;
    confirm.disabled = edit.disabled = true;
    confirm.textContent = 'Transmission de votre déclaration…';
    error.hidden = true;
    const controller = new AbortController();
    // Dépôt, réservation d'envoi, fournisseur et suivi : quatre appels de 8 s maximum.
    const timeout = setTimeout(() => controller.abort(), 40_000);
    try {
      const response = await fetch(page.dataset.withdrawalEndpoint!, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...declaration, requestId, confirmWithdrawal: true }),
        signal: controller.signal, credentials: 'omit', cache: 'no-store',
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 422) { requiresEdit = true; throw new Error('Utilisez « Modifier ma déclaration » pour vérifier vos informations, puis confirmez à nouveau.'); }
        if (response.status === 429) throw new Error('Le service reçoit trop de demandes. Vous pouvez réessayer ou notifier votre rétractation à contact@senria.app.');
        if (response.status === 409) {
          requestId = '';
          requiresEdit = true;
          throw new Error('Cette tentative n’a pas pu être confirmée. Utilisez « Modifier ma déclaration », puis confirmez à nouveau.');
        }
        throw new Error('Nous n’avons pas pu confirmer le dépôt. Vous pouvez réessayer ou envoyer votre déclaration à contact@senria.app.');
      }
      if (typeof result.receiptText !== 'string' || typeof result.email !== 'string'
        || !/^SE-RET-[0-9A-F-]{36}$/.test(result.reference ?? '')
        || !['sent', 'pending'].includes(result.acknowledgement)) {
        throw new Error('Le dépôt n’a pas pu être confirmé à l’écran. Réessayez ou contactez contact@senria.app.');
      }
      document.querySelector('#withdrawal-receipt')!.textContent = result.receiptText;
      document.querySelector('#withdrawal-delivery-status')!.textContent = result.acknowledgement === 'sent'
        ? `L’accusé de réception a été envoyé à ${result.email}. Vous pouvez aussi le télécharger ci-dessous.`
        : 'L’envoi de la copie par e-mail n’a pas encore été confirmé. Votre déclaration est enregistrée : conservez l’accusé téléchargeable ci-dessous.';
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
      downloadUrl = URL.createObjectURL(new Blob([result.receiptText], { type: 'text/plain;charset=utf-8' }));
      download.href = downloadUrl;
      download.download = `${result.reference}.txt`;
      review.hidden = true;
      success.hidden = false;
      form.reset();
      declaration = null;
      serialised = '';
      document.querySelector<HTMLElement>('#withdrawal-success-title')!.focus();
    } catch (caught) {
      showError(caught instanceof DOMException || caught instanceof TypeError
        ? 'La réponse du service n’a pas pu être reçue. Le dépôt a pu parvenir au prestataire. Réessayez pour obtenir votre accusé, ou contactez contact@senria.app.'
        : caught instanceof Error ? caught.message : 'Le service est temporairement indisponible. Contactez contact@senria.app.');
    } finally {
      clearTimeout(timeout);
      sending = false;
      confirm.disabled = requiresEdit;
      edit.disabled = false;
      confirm.textContent = 'Confirmer la rétractation';
    }
  });
  document.querySelector('#withdrawal-print')!.addEventListener('click', () => window.print());
  window.addEventListener('pagehide', (event) => {
    // Garder le lien utilisable lors d'un retour depuis le cache de navigation.
    if (!event.persisted && downloadUrl) URL.revokeObjectURL(downloadUrl);
  });
  // Ne rendre les champs accessibles qu'une fois le parcours JS installé.
  // Sans JS, seules les coordonnées de notification restent affichées.
  entry.hidden = false;
}
