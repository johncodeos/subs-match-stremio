const copyLink = document.getElementById('copy-install-link');
if (copyLink) {
  const installLink = document.getElementById('install-manifest');
  const status = document.getElementById('copy-install-status');
  copyLink.hidden = false;
  copyLink.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(installLink.value);
      status.textContent = 'Install link copied.';
    } catch {
      document.getElementById('install-link-details').open = true;
      installLink.focus();
      installLink.select();
      status.textContent = 'Copy the selected install link.';
    }
  });
}

function setupProviders(form) {
  const picker = document.getElementById('provider-picker');
  const select = document.getElementById('add-provider');
  const summary = document.getElementById('provider-picker-summary');
  const removed = new Set();
  const options = [...select.options].slice(1);
  const inputFor = (option) => form.elements.namedItem(option.value);

  function setVisible(option, visible) {
    inputFor(option).closest('[data-provider-field]').hidden = !visible;
    option.disabled = visible;
    option.hidden = visible;
  }

  for (const option of options) {
    const input = inputFor(option);
    setVisible(option, input.dataset.saved === 'true' || Boolean(input.value));
    const remove = input.closest('[data-provider-field]').querySelector('[data-remove-provider]');
    remove.hidden = false;
    remove.addEventListener('click', () => {
      removed.add(input.name);
      setVisible(option, false);
      updatePicker();
      picker.open = true;
      select.focus();
    });
  }

  function updatePicker() {
    picker.hidden = options.every((option) => option.disabled);
    picker.open = !options.some((option) => option.disabled);
    summary.hidden = picker.open;
  }

  select.addEventListener('change', () => {
    const option = select.selectedOptions[0];
    if (!option?.value || option.disabled) return;
    const input = inputFor(option);
    removed.delete(input.name);
    setVisible(option, true);
    select.value = '';
    updatePicker();
    input.focus();
  });
  form.addEventListener('formdata', ({ formData }) => {
    for (const name of removed) {
      formData.delete(name);
      formData.set('clear_' + name, '1');
    }
  });
  updatePicker();
}

function setupWizard(form) {
  const steps = [...form.querySelectorAll('[data-setup-step]')];
  const nav = document.querySelector('[data-wizard-nav]');
  if (!nav || !steps.length) return null;
  let active = 0;
  const tabs = [...nav.querySelectorAll('[data-wizard-go]')];

  function show(index, focus = true) {
    active = index;
    steps.forEach((step, i) => { step.hidden = i !== index; });
    tabs.forEach((tab, i) => {
      if (i === index) tab.setAttribute('aria-current', 'step');
      else tab.removeAttribute('aria-current');
    });
    if (focus) {
      const heading = steps[index].querySelector('.step-heading');
      heading.focus({ preventScroll: true });
      nav.scrollIntoView({ block: 'nearest' });
    }
  }

  function missing(panel, formData, bringIntoView = true) {
    const names = panel.dataset.requiredFields.split(' ');
    const fields = names.flatMap((name) => [...form.querySelectorAll('[name="' + name + '"]:not([type="hidden"])')]);
    const complete = fields.some((input) => formData.getAll(input.name).some((value) => value.trim()) ||
      (input.dataset.saved === 'true' && !formData.has('clear_' + input.name)));
    panel.querySelector('[data-required-error]').textContent = complete ? '' : panel.dataset.requiredMessage;
    if (complete) return false;
    if (!bringIntoView) return true;
    const step = Number(panel.closest('[data-setup-step]').dataset.setupStep);
    if (step !== active) show(step);
    const visible = fields.find((input) => input.getClientRects().length);
    if (visible) visible.focus();
    else {
      const picker = panel.querySelector('#provider-picker');
      if (picker) {
        picker.open = true;
        picker.querySelector('select').focus();
      }
    }
    return true;
  }

  function validate(through) {
    const formData = new FormData(form);
    for (const step of steps.slice(0, through + 1)) {
      for (const panel of step.querySelectorAll('[data-required-message]')) {
        if (missing(panel, formData)) return false;
      }
    }
    return true;
  }

  for (const button of [...tabs, ...form.querySelectorAll('[data-wizard-go]')]) {
    button.addEventListener('click', () => {
      const next = Number(button.dataset.wizardGo);
      if (next <= active || validate(next - 1)) show(next);
    });
  }

  function refreshError(event) {
    const panel = event.target.closest('[data-required-message]');
    if (panel?.querySelector('[data-required-error]').textContent) missing(panel, new FormData(form), false);
  }
  form.addEventListener('input', refreshError);
  form.addEventListener('change', refreshError);

  nav.hidden = false;
  form.dataset.guidedSetup = '';
  form.noValidate = true;
  for (const item of form.querySelectorAll('[data-wizard-only]')) item.hidden = false;
  show(0, false);
  return (event) => {
    if (active < steps.length - 1) {
      event.preventDefault();
      if (validate(active)) show(active + 1);
      return;
    }
    if (!validate(active)) {
      event.preventDefault();
      return;
    }
    for (const input of form.elements) {
      if (!input.willValidate || input.validity.valid) continue;
      event.preventDefault();
      const step = input.closest('[data-setup-step]');
      if (step && Number(step.dataset.setupStep) !== active) show(Number(step.dataset.setupStep));
      for (let parent = input.parentElement; parent && parent !== form; parent = parent.parentElement) {
        if (parent.tagName === 'DETAILS') parent.open = true;
      }
      input.reportValidity();
      break;
    }
  };
}

function setupForm(form) {
  const csrf = form.elements.namedItem('csrf').value;
  const configurePath = form.getAttribute('action');
  setupProviders(form);
  const languages = [...form.querySelectorAll('input[type="checkbox"][name="LANGUAGES"]')];
  const languageToggle = form.querySelector('[data-language-toggle]');
  const languageCount = form.querySelector('[data-language-count]');
  if (languages.length && languageToggle && languageCount) {
    const updateLanguages = () => {
      const selected = languages.filter((field) => field.checked).length;
      languageCount.textContent = selected + ' of ' + languages.length + ' selected';
      languageToggle.textContent = selected === languages.length ? 'Clear all' : 'Select all';
      if (selected) form.querySelector('#languages ~ [data-required-error]').textContent = '';
    };
    languageToggle.addEventListener('click', () => {
      const select = languages.some((field) => !field.checked);
      languages.forEach((field) => { field.checked = select; });
      updateLanguages();
    });
    languages.forEach((field) => field.addEventListener('change', updateLanguages));
    languageToggle.closest('.language-toolbar').hidden = false;
    updateLanguages();
  }
  const position = form.elements.namedItem('EXACT_MATCH_POSITION');
  const preview = document.getElementById('match-label-preview');
  const examples = JSON.parse(preview.dataset.examples);
  const webPreview = document.querySelector('[data-web-preview]');
  const placement = document.querySelector('[data-preview-controls]');
  const choices = [...placement.querySelectorAll('input[type="radio"]')];
  const packs = JSON.parse(webPreview.dataset.previewByLanguage);
  const updatePreview = () => {
    const selected = languages.filter((field) => field.checked).map((field) => field.value);
    const lang = selected.includes('el') ? 'el' : selected[0] ?? 'el';
    preview.textContent = examples[position.value];
    webPreview.textContent = packs[lang][position.value];
    for (const option of choices) option.checked = option.value === position.value;
  };
  position.addEventListener('change', updatePreview);
  for (const option of choices) option.addEventListener('change', () => {
    position.value = option.value;
    updatePreview();
  });
  for (const field of languages) field.addEventListener('change', updatePreview);
  languageToggle?.addEventListener('click', updatePreview);
  placement.hidden = false;
  updatePreview();

  for (const input of form.querySelectorAll('textarea')) {
    form.addEventListener('formdata', ({ formData }) => {
      if (input.value === input.defaultValue) formData.delete(input.name);
      else if (!input.value.trim()) formData.set(`clear_${input.name}`, '1');
    });
  }

  for (const button of form.querySelectorAll('.visibility-toggle')) {
    const input = document.getElementById(button.getAttribute('aria-controls'));
    const error = document.getElementById(`error-${input.id}`);
    const label = input.labels[0].textContent;
    const saved = input.dataset.saved === 'true';
    let loaded = false;
    let edited = false;
    button.hidden = false;

    input.addEventListener('input', () => {
      edited = true;
      if (saved) input.placeholder = '';
      error.textContent = '';
    });

    form.addEventListener('formdata', ({ formData }) => {
      if (loaded && !edited) formData.delete(input.name);
      if (saved && edited && !input.value.trim()) formData.set(`clear_${input.name}`, '1');
    });

    button.addEventListener('click', async () => {
      const show = input.type === 'password';
      if (show && saved && !loaded && !edited && !input.value) {
        button.disabled = true;
        error.textContent = '';
        try {
          const response = await fetch(`${configurePath}/reveal`, {
            method: 'POST',
            body: new URLSearchParams({ csrf, field: input.name })
          });
          if (!response.ok) throw new Error('Could not load saved value');
          const { value } = await response.json();
          if (typeof value !== 'string') throw new Error('Invalid saved value');
          if (!edited && !input.value) {
            input.value = value;
            input.placeholder = '';
            loaded = true;
          }
        } catch {
          error.textContent = 'Could not load the saved value. Reload Configure and try again.';
          return;
        } finally {
          button.disabled = false;
        }
      }

      input.type = show ? 'text' : 'password';
      const action = `${show ? 'Hide' : 'Show'} ${label}`;
      button.setAttribute('aria-label', action);
      button.title = action;
    });
  }

  if (form.hasAttribute('data-wizard')) {
    const validateWizard = setupWizard(form);
    if (validateWizard) {
      form.addEventListener('submit', validateWizard);
      return;
    }
  }

  const requiredGroups = [...form.querySelectorAll('[data-required-message]')].map((section) => ({
    fields: [...section.querySelectorAll('input:not([type="hidden"])[name], textarea[name]')]
      .filter((input) => section.dataset.requiredFields.split(' ').includes(input.name)),
    panel: section,
    error: section.querySelector('[data-required-error]'),
    message: section.dataset.requiredMessage
  }));

  form.addEventListener('submit', (event) => {
    const formData = new FormData(form);
    let firstMissing;
    for (const { fields, error, message, panel } of requiredGroups) {
      const complete = fields.some((input) => formData.getAll(input.name).some((value) => value.trim()) ||
        (input.dataset.saved === 'true' && !formData.has(`clear_${input.name}`)));
      error.textContent = complete ? '' : message;
      if (!complete) {
        firstMissing ??= fields.find((input) => input.getClientRects().length);
        if (!firstMissing) {
          const picker = panel.querySelector('#provider-picker');
          if (picker) {
            picker.open = true;
            firstMissing = picker.querySelector('select');
          }
        }
      }
    }
    if (firstMissing) {
      event.preventDefault();
      firstMissing.focus();
    }
  });
}

const form = document.getElementById('configure-settings');
if (form) {
  setupForm(form);
  form.dataset.uiReady = '';
}
