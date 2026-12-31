<script lang="ts">
  import { LETTER_PAPERS, LETTER_INKS, LETTER_SEALS, getPaperTheme } from '$lib/domain/letterThemes';
  import { MAX_LETTER_LEN, splitGraphemes } from '$lib/utils/letterShare';
  import { t, type Dict } from '$lib/i18n';
  import Icon from './Icon.svelte';

  interface Props {
    dict: Dict;
    text: string;
    to: string;
    from: string;
    paper: string;
    ink: string;
    dir: 'h' | 'v';
    seal: string;
    textareaEl?: HTMLTextAreaElement | null;
    onTextChange: (v: string) => void;
    onToChange: (v: string) => void;
    onFromChange: (v: string) => void;
    onPaperChange: (v: string) => void;
    onInkChange: (v: string) => void;
    onToggleDir: () => void;
    onSealChange: (v: string) => void;
    /** Optional visible heading (defaults to the standalone /letter title). */
    heading?: string;
  }

  let {
    dict, text, to, from, paper, ink, dir, seal, textareaEl = $bindable(null),
    onTextChange, onToChange, onFromChange, onPaperChange, onInkChange, onToggleDir, onSealChange, heading = undefined,
  }: Props = $props();

  const charCount = $derived(splitGraphemes(text).length);
</script>

<div class="lab-hero" style="margin-bottom:12px;">
  <h1>{heading ?? t(dict, 'letterTitle')}</h1>
</div>
<section class="letter-composer" aria-label={t(dict, 'letterTitle')}>
  <textarea
    bind:this={textareaEl}
    class="letter-textarea"
    rows={3}
    value={text}
    oninput={(e) => {
      const val = e.currentTarget.value;
      const chars = splitGraphemes(val);
      onTextChange(chars.length > MAX_LETTER_LEN ? chars.slice(0, MAX_LETTER_LEN).join('') : val);
    }}
    placeholder={t(dict, 'letterPlaceholder')}
  ></textarea>
  <div class="letter-composer-row">
    <label class="letter-name-field">
      <span>{t(dict, 'letterToLabel')}</span>
      <input type="text" maxlength={32} value={to} oninput={(e) => onToChange(e.currentTarget.value)} placeholder={t(dict, 'letterToPlaceholder')} />
    </label>
    <label class="letter-name-field">
      <span>{t(dict, 'letterFromLabel')}</span>
      <input type="text" maxlength={32} value={from} oninput={(e) => onFromChange(e.currentTarget.value)} placeholder={t(dict, 'letterFromPlaceholder')} />
    </label>
    <span class="letter-char-count">{charCount} / {MAX_LETTER_LEN}</span>
  </div>

  <div class="letter-custom-bar">
    <div class="letter-custom-group" role="group" aria-label="Paper style">
      {#each LETTER_PAPERS as p (p.id)}
        <button type="button" class="paper-pill {paper === p.id ? 'active' : ''}" onclick={() => onPaperChange(p.id)}>
          <span class="paper-dot" style="background:{p.swatch};border-color:{p.swatchRing};"></span>
          <span>{t(dict, `letterPaper${p.id[0].toUpperCase()}${p.id.slice(1)}`)}</span>
        </button>
      {/each}
    </div>
    <div class="letter-custom-group" role="group" aria-label="Ink, direction, and seal">
      {#each LETTER_INKS as i (i.id)}
        <button type="button" class="ink-dot-btn {ink === i.id ? 'active' : ''}" title={i.id} aria-label={i.id} onclick={() => onInkChange(i.id)}>
          <span class="ink-dot" style="background:{getPaperTheme(paper).dark ? i.dark : i.swatch};"></span>
        </button>
      {/each}
      <span class="custom-divider" aria-hidden="true"></span>
      <button type="button" class="dir-pill {dir === 'v' ? 'active' : ''}" onclick={onToggleDir} title={dir === 'v' ? t(dict, 'letterDirV') : t(dict, 'letterDirH')}>
        <Icon name={dir === 'v' ? 'align-vertical' : 'align-left'} size={13} />
        <span>{dir === 'v' ? t(dict, 'letterDirV') : t(dict, 'letterDirH')}</span>
      </button>
      <span class="custom-divider" aria-hidden="true"></span>
      {#each LETTER_SEALS as s (s.id)}
        <button type="button" class="seal-pick-btn is-{s.shape} {seal === s.id ? 'active' : ''}" style="background:{s.bg};" onclick={() => onSealChange(s.id)} aria-label={s.char}>
          {s.char}
        </button>
      {/each}
    </div>
  </div>
</section>
