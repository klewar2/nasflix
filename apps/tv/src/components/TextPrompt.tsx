import { useEffect, useRef, useState } from 'react';
import { KEY, useRemoteKeys } from '../hooks/useRemoteKeys';

interface Props {
  label: string;
  placeholder?: string;
  initialValue?: string;
  pending?: boolean;
  error?: string | null;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

/**
 * Saisie de texte modale à la télécommande : le champ natif ouvre le clavier
 * virtuel webOS. OK (Entrée) valide, RETOUR annule. Le parent doit ignorer ses
 * propres touches tant que la saisie est affichée.
 */
export default function TextPrompt({ label, placeholder, initialValue = '', pending, error, onSubmit, onCancel }: Props) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  useRemoteKeys((e) => {
    if (e.keyCode === KEY.BACK) {
      e.preventDefault();
      onCancel();
    } else if (e.keyCode === KEY.OK) {
      e.preventDefault();
      const trimmed = value.trim();
      if (trimmed && !pending) onSubmit(trimmed);
    }
  }, [value, pending, onSubmit, onCancel]);

  return (
    <div style={{
      position: 'fixed', top: 0, right: 0, bottom: 0, left: 0, zIndex: 300,
      background: 'rgba(7,7,10,0.75)',
      display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
    }}>
      <div style={{
        marginTop: '12vh', width: '18rem', padding: '0.8rem 1rem',
        background: 'var(--bg-elevated)', border: '1px solid var(--line-strong)', borderRadius: '8px',
        boxShadow: '0 24px 64px rgba(0,0,0,0.7)',
      }}>
        <div className="uppercase-eyebrow" style={{ marginBottom: '0.4rem' }}>{label}</div>
        <input
          ref={inputRef}
          type="text"
          value={value}
          maxLength={60}
          onChange={(e) => setValue(e.target.value)}
          placeholder={placeholder}
          style={{
            width: '100%', boxSizing: 'border-box',
            background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.35)',
            borderRadius: '6px', padding: '0.3rem 0.5rem',
            color: '#fff', fontSize: '0.56rem', fontFamily: 'inherit', outline: 'none',
          }}
        />
        {error && (
          <div style={{ marginTop: '0.3rem', fontSize: '0.38rem', color: '#fca5a5' }}>{error}</div>
        )}
        <div style={{ marginTop: '0.4rem', fontFamily: 'var(--mono)', fontSize: '0.32rem', color: 'var(--text-dim)', letterSpacing: '0.06em' }}>
          {pending ? 'ENREGISTREMENT…' : 'OK : VALIDER · RETOUR : ANNULER'}
        </div>
      </div>
    </div>
  );
}
