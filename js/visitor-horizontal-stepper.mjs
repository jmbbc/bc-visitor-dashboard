const steps = [
  {name:'Penghuni', title:'Butiran penghuni', selectors:['.section-1']},
  {name:'Tujuan', title:'Tujuan kemasukan', selectors:['.section-2']},
  {name:'Pelawat', title:'Pelawat & kenderaan', selectors:['.section-3']},
  {name:'Ringkasan', title:'Ringkasan & bayaran', selectors:['.section-5','.section-4','.section-steps']}
];

export function initVisitorStepper(form) {
  if (!form || form.dataset.horizontalStepperReady) return;
  const groups = steps.map(step => step.selectors.map(selector => form.querySelector(selector)));
  if (groups.some(group => group.some(section => !section))) return;
  form.dataset.horizontalStepperReady = 'true';

  const navigation = document.createElement('nav');
  navigation.className = 'visitor-stepper-navigation';
  navigation.setAttribute('aria-label','Langkah pendaftaran');
  navigation.innerHTML = '<p><strong data-step-count></strong><span data-step-title></span></p><div class="visitor-stepper-links"></div>';
  const links = navigation.querySelector('.visitor-stepper-links');
  const buttons = steps.map((step, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'visitor-stepper-link';
    button.innerHTML = '<b>'+(index+1)+'</b><span>'+step.name+'</span>';
    links.append(button);
    return button;
  });

  const viewport = document.createElement('div');
  viewport.className = 'visitor-stepper-window';
  const track = document.createElement('div');
  track.className = 'visitor-stepper-track';
  viewport.append(track);
  groups[0][0].before(navigation, viewport);
  const slides = groups.map((sections, index) => {
    const slide = document.createElement('section');
    slide.className = 'visitor-stepper-slide';
    slide.setAttribute('aria-label',steps[index].title);
    slide.append(...sections);
    track.append(slide);
    return slide;
  });

  const actions = document.createElement('div');
  actions.className = 'visitor-stepper-actions';
  actions.innerHTML = '<button type="button" class="visitor-stepper-back">← Kembali</button><button type="button" class="visitor-stepper-next">Seterusnya →</button>';
  viewport.after(actions);
  const back = actions.querySelector('.visitor-stepper-back');
  const next = actions.querySelector('.visitor-stepper-next');
  const media = matchMedia('(max-width: 760px)');
  const preview = ['localhost','127.0.0.1'].includes(location.hostname)
    && new URLSearchParams(location.search).get('stepper') === '1';
  if (preview) document.body.classList.add('visitor-stepper-preview');

  const optionsSection = form.querySelector('.section-options');
  const optionsOrigin = document.createComment('Original options position');
  const optionsPanel = document.createElement('details');
  optionsPanel.className = 'visitor-stepper-options';
  optionsPanel.open = false;
  optionsPanel.innerHTML = '<summary><span class="visitor-stepper-options-icon" aria-hidden="true">⚙</span><span class="visitor-stepper-options-label"><strong>Panduan &amp; Pilihan</strong></span><span class="visitor-stepper-options-more" aria-hidden="true">⋯</span></summary>';
  if (optionsSection) {
    optionsSection.before(optionsOrigin);
    form.prepend(optionsPanel);
  }

  const shortcuts = document.createElement('div');
  shortcuts.className = 'visitor-stepper-shortcuts';
  shortcuts.setAttribute('role','group');
  shortcuts.setAttribute('aria-label','Panduan parkir dan pilihan tambahan');
  const parkingGuide = document.getElementById('openParkingGuideBtn');
  if (parkingGuide) {
    const guide = document.createElement('button');
    guide.type = 'button';
    guide.className = 'visitor-stepper-shortcut parking';
    guide.setAttribute('aria-label','Lihat panduan dan kadar parkir');
    guide.title = 'Panduan dan kadar parkir';
    guide.innerHTML = '<span class="visitor-shortcut-icon" aria-hidden="true">P</span><span class="visitor-shortcut-label">Panduan parkir</span>';
    guide.addEventListener('click',()=>parkingGuide.click());
    shortcuts.append(guide);
  }
  const shortcutDefinitions = [
    {id:'repeatModeActionBtn',label:'Berulang',title:'Pendaftaran Berulang',icon:'↻',kind:'repeat'},
    {id:'amendLastBtn',label:'Guna semula',title:'Guna Semula Maklumat',icon:'↥',kind:'recall'},
    {id:'clearBtn',label:'Kosongkan',title:'Kosongkan Borang',icon:'×',kind:'clear'}
  ];
  for (const item of shortcutDefinitions) {
    const original = form.querySelector('#'+item.id);
    if (!original) continue;
    const shortcut = document.createElement('button');
    shortcut.type = 'button';
    shortcut.className = 'visitor-stepper-shortcut '+item.kind;
    shortcut.setAttribute('aria-label',item.title);
    shortcut.title = item.title;
    shortcut.innerHTML = '<span class="visitor-shortcut-icon" aria-hidden="true">'+item.icon+'</span><span class="visitor-shortcut-label">'+item.label+'</span>';
    function sync() {
      shortcut.disabled = original.disabled;
      if (item.kind === 'repeat') {
        const active = original.getAttribute('aria-pressed') === 'true' || original.getAttribute('aria-checked') === 'true';
        shortcut.setAttribute('aria-pressed',String(active));
      }
    }
    shortcut.addEventListener('click',()=>{original.click();sync();});
    new MutationObserver(sync).observe(original,{attributes:true,attributeFilter:['disabled','aria-pressed','aria-checked']});
    sync();
    shortcuts.append(shortcut);
  }
  const adminLink = form.querySelector('.visitor-admin-help-link');
  if (adminLink) {
    const help = adminLink.cloneNode(false);
    help.className = 'visitor-stepper-shortcut help';
    help.setAttribute('aria-label','Bantuan melalui WhatsApp Admin');
    help.title = 'WhatsApp Admin';
    help.innerHTML = '<span class="visitor-shortcut-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="23" height="23" fill="currentColor"><path d="M12 2a9.7 9.7 0 0 0-8.32 14.7L2 22l5.4-1.63A9.8 9.8 0 1 0 12 2zm0 2a7.8 7.8 0 1 1-3.95 14.53l-.42-.24-2.6.79.8-2.52-.27-.43A7.8 7.8 0 0 1 12 4zm-3.1 3.4c-.32 0-.64.1-.89.38-.43.47-.9 1.18-.9 2.3 0 1.11.82 2.28.94 2.43.12.15 1.61 2.54 3.95 3.48 1.93.78 2.35.63 2.77.59.43-.04 1.46-.59 1.66-1.16.21-.57.21-1.05.15-1.16-.06-.1-.23-.15-.47-.27l-1.66-.79c-.23-.09-.4-.14-.56.1-.17.25-.64.79-.78.95-.14.17-.28.19-.52.07-.25-.12-1.04-.38-1.98-1.21-.73-.65-1.22-1.45-1.36-1.69-.14-.25-.01-.38.11-.5l.4-.46c.14-.15.18-.26.27-.42.08-.16.04-.31-.03-.43l-.75-1.8c-.19-.44-.4-.41-.56-.41z"/></svg></span><span class="visitor-shortcut-label">Bantuan</span>';
    shortcuts.append(help);
  }
  const shortcutHelp = document.createElement('details');
  shortcutHelp.className = 'visitor-stepper-shortcut-help';
  shortcutHelp.innerHTML = '<summary>Lihat penerangan <span aria-hidden="true">⌄</span></summary><dl><dt>Panduan parkir</dt><dd>Lihat panduan dan kadar parkir pelawat.</dd><dt>Berulang</dt><dd>Kekalkan unit, kategori dan nama penghuni untuk pendaftaran seterusnya.</dd><dt>Guna semula</dt><dd>Isi semula maklumat pendaftaran terdahulu yang disimpan pada peranti ini. Aktif apabila rekod tersedia.</dd><dt>Kosongkan</dt><dd>Kosongkan semua medan borang semasa.</dd><dt>Bantuan</dt><dd>Hubungi admin melalui WhatsApp sekiranya memerlukan bantuan.</dd></dl>';
  if (optionsSection) optionsSection.prepend(shortcuts, shortcutHelp);

  const optionsSummary = optionsPanel.querySelector('summary');
  optionsSummary.setAttribute('aria-label','Panduan dan pilihan tambahan');
  document.addEventListener('pointerdown',event=>{
    if (enabled && optionsPanel.open && !optionsPanel.contains(event.target)) optionsPanel.open = false;
  });
  optionsPanel.addEventListener('keydown',event=>{
    if (event.key === 'Escape' && optionsPanel.open) {
      optionsPanel.open = false;
      optionsSummary.focus();
    }
  });
  shortcuts.addEventListener('click',event=>{
    if (event.target.closest('.visitor-stepper-shortcut:not(:disabled)')) optionsPanel.open = false;
  });

  function placeOptions() {
    if (!optionsSection) return;
    optionsPanel.hidden = !enabled;
    if (enabled) optionsPanel.append(optionsSection);
    else optionsOrigin.after(optionsSection);
  }

  let enabled = false;
  let current = 0;
  let touchOrigin = null;

  function fit() {
    if (enabled) viewport.style.height = slides[current].offsetHeight + 'px';
  }

  function render() {
    track.style.transform = enabled ? 'translateX(-' + current * 100 + '%)' : '';
    slides.forEach((slide,index) => {
      slide.inert = enabled && index !== current;
      if (enabled) slide.setAttribute('aria-hidden', String(index !== current));
      else slide.removeAttribute('aria-hidden');
    });
    buttons.forEach((button,index) => {
      button.classList.toggle('is-past',index < current);
      if (index === current) button.setAttribute('aria-current','step');
      else button.removeAttribute('aria-current');
    });
    navigation.querySelector('[data-step-count]').textContent = 'Langkah '+(current+1)+' daripada '+steps.length;
    navigation.querySelector('[data-step-title]').textContent = steps[current].title;
    back.disabled = current === 0;
    actions.classList.toggle('is-last', current === steps.length-1);
    fit();
  }

  function go(index, scroll=false) {
    if (!enabled) return;
    current = Math.max(0,Math.min(steps.length-1,index));
    if (document.activeElement && slides.some((slide,i)=>i!==current && slide.contains(document.activeElement))) document.activeElement.blur();
    render();
    if (scroll && navigation.getBoundingClientRect().top < 0) navigation.scrollIntoView({block:'start',behavior:'smooth'});
  }

  function updateMode() {
    enabled = media.matches || preview;
    form.classList.toggle('visitor-stepper-enabled', enabled);
    document.body.classList.toggle('visitor-horizontal-mode', enabled);
    placeOptions();
    if (!enabled) viewport.style.height = '';
    render();
  }

  buttons.forEach((button,index)=>button.addEventListener('click',()=>go(index)));
  back.addEventListener('click',()=>go(current-1,true));
  next.addEventListener('click',()=>go(current+1,true));
  form.addEventListener('visitor:reveal-field',event=>{
    const index=slides.findIndex(slide=>slide.contains(event.detail?.field));
    if(index>=0)go(index);
  });
  form.addEventListener('submit',event=>{
    if(enabled && current!==steps.length-1){
      event.preventDefault();
      event.stopImmediatePropagation();
      go(current+1,true);
    }
  },true);
  form.querySelector('#clearBtn')?.addEventListener('click',()=>go(0,true));
  viewport.addEventListener('touchstart',event=>{
    if(event.target.closest('input,select,textarea,button,a,summary')) return;
    const touch=event.changedTouches[0];
    touchOrigin={x:touch.clientX,y:touch.clientY};
  },{passive:true});
  viewport.addEventListener('touchend',event=>{
    if(!touchOrigin) return;
    const touch=event.changedTouches[0];
    const dx=touch.clientX-touchOrigin.x,dy=touch.clientY-touchOrigin.y;
    touchOrigin=null;
    if(Math.abs(dx)>55 && Math.abs(dx)>Math.abs(dy)*1.3)go(current+(dx<0?1:-1));
  },{passive:true});
  viewport.addEventListener('touchcancel',()=>{touchOrigin=null;},{passive:true});
  const observer=new ResizeObserver(fit);
  slides.forEach(slide=>observer.observe(slide));
  media.addEventListener('change',updateMode);
  updateMode();
}
initVisitorStepper(document.getElementById('visitorForm'));
