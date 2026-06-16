import React from 'react';
import { GitHostService } from '../../utils/gitHost';

interface IconProps {
  className?: string;
  size?: number;
}

export const GitHubIcon: React.FC<IconProps> = ({ className = 'w-4 h-4', size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
    />
  </svg>
);

export const GitLabIcon: React.FC<IconProps> = ({ className = 'w-4 h-4', size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    className={className}
    aria-hidden="true"
  >
    <path
      d="M22.65 14.39L20.61 8.11C20.48 7.7 20.06 7.42 19.63 7.42C19.2 7.42 18.78 7.7 18.65 8.11L16.94 13.39H7.06L5.35 8.11C5.22 7.7 4.8 7.42 4.37 7.42C3.94 7.42 3.52 7.7 3.39 8.11L1.35 14.39C1.19 14.88 1.36 15.42 1.78 15.72L11.55 22.82C11.82 23.02 12.18 23.02 12.45 22.82L22.22 15.72C22.64 15.42 22.81 14.88 22.65 14.39Z"
      fill="#E24329"
    />
    <path
      d="M12 22.82L16.94 13.39H7.06L12 22.82Z"
      fill="#E24329"
    />
    <path
      d="M1.35 14.39L7.06 13.39L4.37 7.42C3.94 7.42 3.52 7.7 3.39 8.11L1.35 14.39Z"
      fill="#FC6D26"
    />
    <path
      d="M22.65 14.39L16.94 13.39L19.63 7.42C20.06 7.42 20.48 7.7 20.61 8.11L22.65 14.39Z"
      fill="#FC6D26"
    />
    <path
      d="M12 22.82L7.06 13.39H1.78C1.36 15.42 1.19 14.88 1.78 15.72L12 22.82Z"
      fill="#FCA326"
    />
    <path
      d="M12 22.82L16.94 13.39H22.22C22.64 15.42 22.81 14.88 22.22 15.72L12 22.82Z"
      fill="#FCA326"
    />
  </svg>
);

export const CodebergIcon: React.FC<IconProps> = ({ className = 'w-4 h-4', size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3.2c1.78 0 3.42.63 4.71 1.68l-4.71 7.07-4.71-7.07A7.95 7.95 0 0 1 12 5.2zm-6.4 6.8c0-.62.08-1.22.23-1.8l3.77 5.65H4.28a7.9 7.9 0 0 1-.68-3.85zm1.51 5.34l3.11-4.66 3.11 4.66H7.11zm9.78-5.34c0 1.4-.38 2.72-1.04 3.85h-1.32l3.77-5.65c.15.58.23 1.18.23 1.8z" />
  </svg>
);

export const BitbucketIcon: React.FC<IconProps> = ({ className = 'w-4 h-4', size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <path d="M2.65 3C2.3 3 2 3.3 2 3.65c0 .08.02.16.05.23l3.85 16.5c.08.34.38.58.73.58h10.74c.35 0 .65-.24.73-.58L21.95 3.88c.03-.07.05-.15.05-.23 0-.35-.3-.65-.65-.65H2.65zM13.9 14.5H10.1L9.15 9.5h5.7l-.95 5z" />
  </svg>
);

export const GiteaIcon: React.FC<IconProps> = ({ className = 'w-4 h-4', size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <path d="M12 2a9 9 0 0 0-9 9c0 4.28 3.01 7.86 7.02 8.76v-2.06A7.008 7.008 0 0 1 5 11a7 7 0 0 1 14 0c0 3.39-2.42 6.22-5.6 6.86v2.03C17.65 19.19 21 15.48 21 11a9 9 0 0 0-9-9zm-1 5v4h4v-4h-4zm-1.5 6a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm5 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z" />
  </svg>
);

export const ForgejoIcon: React.FC<IconProps> = ({ className = 'w-4 h-4', size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <path d="M12 2C8 6 6 9 6 13a6 6 0 0 0 12 0c0-4-2-7-6-11zm0 15a3 3 0 0 1-3-3c0-1.8 1.2-3.3 3-5.2 1.8 1.9 3 3.4 3 5.2a3 3 0 0 1-3 3z" />
  </svg>
);

export const AzureDevOpsIcon: React.FC<IconProps> = ({ className = 'w-4 h-4', size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <path d="M22 6.5l-6.8-4.5L7 6l4.5 3.5L3 13.5l4 6.5 9-3 6-3.5V6.5zm-5.5 8l-5.5 1.8-2.5-4 4.5-3.5L16.5 11v3.5z" />
  </svg>
);

export const SourceHutIcon: React.FC<IconProps> = ({ className = 'w-4 h-4', size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <path d="M12 2L3 7v10l9 5 9-5V7l-9-5zm0 2.2L18.8 8 12 11.8 5.2 8 12 4.2zm-7 5.2l6 3.3v7.1l-6-3.3V9.4zm8 10.4v-7.1l6-3.3v7.1l-6 3.3z" />
  </svg>
);

export const GitGenericIcon: React.FC<IconProps> = ({ className = 'w-4 h-4', size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <path d="M21.62 10.79l-8.41-8.41a2.82 2.82 0 0 0-3.99 0L7.23 4.37 9.21 6.35a1.86 1.86 0 0 1 1.77.46 1.86 1.86 0 0 1 .46 1.77l2.84 2.84a1.86 1.86 0 0 1 1.77-.46 1.87 1.87 0 1 1-1.32 3.19l-2.61-2.61v4.75a1.86 1.86 0 1 1-1.87-1.84c.18 0 .35.03.52.08v-4.9a1.86 1.86 0 0 1-.52-1.92L7.49 5.89 2.38 11a2.82 2.82 0 0 0 0 3.99l8.41 8.41a2.82 2.82 0 0 0 3.99 0l6.84-6.84a2.82 2.82 0 0 0 0-3.77z" />
  </svg>
);

export const GitHostIcon: React.FC<{ service: GitHostService | string; className?: string; size?: number }> = ({
  service,
  className,
  size = 14,
}) => {
  switch (service) {
    case 'github':
      return <GitHubIcon className={className ?? 'w-3.5 h-3.5 text-white/90'} size={size} />;
    case 'gitlab':
      return <GitLabIcon className={className ?? 'w-3.5 h-3.5'} size={size} />;
    case 'codeberg':
      return <CodebergIcon className={className ?? 'w-3.5 h-3.5 text-[#2185D0]'} size={size} />;
    case 'bitbucket':
      return <BitbucketIcon className={className ?? 'w-3.5 h-3.5 text-[#2684FF]'} size={size} />;
    case 'gitea':
      return <GiteaIcon className={className ?? 'w-3.5 h-3.5 text-[#609926]'} size={size} />;
    case 'forgejo':
      return <ForgejoIcon className={className ?? 'w-3.5 h-3.5 text-[#E35F26]'} size={size} />;
    case 'azure':
      return <AzureDevOpsIcon className={className ?? 'w-3.5 h-3.5 text-[#0078D7]'} size={size} />;
    case 'sourcehut':
      return <SourceHutIcon className={className ?? 'w-3.5 h-3.5 text-white/80'} size={size} />;
    default:
      return <GitGenericIcon className={className ?? 'w-3.5 h-3.5 text-[#F05032]'} size={size} />;
  }
};
