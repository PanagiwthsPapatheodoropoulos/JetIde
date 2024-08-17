import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { DiffEditor } from '@monaco-editor/react';
import { X, Columns, Split, ArrowLeftRight, Check, Save } from 'lucide-react';
import { MONACO_THEME } from '../../theme/themeManager';
import { postJson } from '../../utils/api';
import { ideActions } from '../../store/ideStore';

export interface CompareRequest {
  originalTitle?: string;
  originalText: string;
  modifiedTitle?: string;
  modifiedText: string;
  language?: string;
  filePath?: string; // If set, can save modifications back to disk
}

export interface TextDiffModalProps {
  isOpen: boolean;
  onClose: () => void;
  request: CompareRequest | null;
}

export const TextDiffModal: React.FC<TextDiffModalProps> = ({ isOpen, onClose, request }) => {
  const [inline, setInline] = useState(false);
  const [modifiedContent, setModifiedContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (request) {
      setModifiedContent(request.modifiedText);
      setSaved(false);
    }
  }, [request]);

  if (!isOpen || !request) return null;

  const handleSave = async () => {
    if (!request.filePath) return;
    setSaving(true);
    try {
      await postJson('/api/fs/write', { filePath: request.filePath, content: modifiedContent });
      setSaved(true);
      ideActions.notify(`Saved changes to ${request.modifiedTitle || request.filePath}`);
      setTimeout(() => setSaved(false), 2000);
    } catch (e: any) {
      ideActions.notify(`✗ Failed to save: ${e?.message ?? e}`);
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[260] select-none text-[13px] font-sans">
      <div className="w-[92vw] h-[88vh] bg-jb-panel border border-jb-border rounded-lg shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="h-10 bg-jb-sidebar border-b border-jb-border px-4 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <ArrowLeftRight className="w-4 h-4 text-jb-blue" />
            <span className="font-semibold text-white text-[13px]">
              {request.originalTitle || 'Original'} ↔ {request.modifiedTitle || 'Modified'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setInline(!inline)}
              className="px-2 py-1 bg-jb-input border border-jb-border hover:bg-jb-hover rounded text-jb-text text-[12px] flex items-center gap-1.5"
              title={inline ? 'Side-by-side View' : 'Unified Inline View'}
            >
              {inline ? <Columns className="w-3.5 h-3.5" /> : <Split className="w-3.5 h-3.5" />}
              <span>{inline ? 'Side-by-Side' : 'Unified'}</span>
            </button>

            {request.filePath && (
              <button
                onClick={handleSave}
                disabled={saving}
                className="px-2.5 py-1 bg-jb-blue hover:bg-blue-600 text-white rounded text-[12px] flex items-center gap-1.5 transition-colors disabled:opacity-50"
                title="Save modified text to file"
              >
                {saved ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
                <span>{saved ? 'Saved' : saving ? 'Saving...' : 'Save'}</span>
              </button>
            )}

            <button
              onClick={onClose}
              className="p-1 hover:bg-jb-hover rounded text-jb-textDim hover:text-white transition-colors ml-2"
              title="Close (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Diff Editor Container */}
        <div className="flex-1 w-full h-full min-h-0 bg-[#1e1f22]">
          <DiffEditor
            original={request.originalText}
            modified={modifiedContent}
            language={request.language || 'plaintext'}
            theme={MONACO_THEME}
            options={{
              renderSideBySide: !inline,
              readOnly: !request.filePath,
              automaticLayout: true,
              fontSize: 13,
              fontFamily: "'JetBrains Mono', Consolas, monospace",
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              renderWhitespace: 'selection',
            }}
            onMount={(editor) => {
              const modModel = editor.getModifiedEditor().getModel();
              if (modModel) {
                modModel.onDidChangeContent(() => {
                  setModifiedContent(modModel.getValue());
                });
              }
            }}
          />
        </div>
      </div>
    </div>,
    document.body
  );
};
