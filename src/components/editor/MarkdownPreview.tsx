import React from 'react';
import { Markdown } from '../toolwindows/extensions/ExtensionsWindow';

interface MarkdownPreviewProps {
  content: string;
  filePath: string;
}

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = ({ content, filePath }) => {
  const dirPath = filePath.replace(/[\\/][^\\/]+$/, '');
  const base = `/api/fs/raw?path=${encodeURIComponent(dirPath)}/`;

  return (
    <div className="h-full w-full bg-jb-bg overflow-auto p-6 select-text font-sans">
      <div className="max-w-3xl mx-auto prose prose-invert">
        <Markdown text={content} base={base} />
      </div>
    </div>
  );
};
