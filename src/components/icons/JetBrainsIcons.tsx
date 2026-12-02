import React from 'react';

// JetIDE mark: refined geometric enterprise mark
export const JetIDELogo: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => {
  const clipId = `jetide-clip-${React.useId().replace(/:/g, '')}`;
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="JetIDE">
      <defs>
        <clipPath id={clipId}>
          <rect width="20" height="20" rx="5" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <rect width="20" height="20" fill="#18191D" />
        <polygon points="10.5,0 20,0 20,9.5" fill="#2563EB" />
        <polygon points="15,0 20,0 20,5" fill="#34D399" opacity="0.88" />
        <polygon points="0,9.5 11.5,20 0,20" fill="#F43F5E" opacity="0.95" />
        <polygon points="0,13.5 7.5,20 0,20" fill="#FB923C" />
        <rect width="20" height="20" fill="#121316" fillOpacity="0.4" />
      </g>
      <rect x="0.5" y="0.5" width="19" height="19" rx="4.5" stroke="#363B44" strokeWidth="1" />
      <path
        d="M7 5.2H11V11.8C11 13.5 9.7 14.8 7.8 14.8C6.4 14.8 5.4 14.1 4.9 13.1"
        stroke="#FFFFFF"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <rect x="12.1" y="13.2" width="4.1" height="1.7" rx="0.6" fill="#60A5FA" />
    </svg>
  );
};

export const GitBranchIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="4.8" cy="3.8" r="1.8" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="11.2" cy="5.8" r="1.8" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="4.8" cy="12.2" r="1.8" stroke="currentColor" strokeWidth="1.4" />
    <path d="M4.8 5.6v4.8M4.8 10.2c0-2 6.4-1.2 6.4-2.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const GitPullArrowIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M11.8 4.2 4.2 11.8m0 0h5.4m-5.4 0V6.4" stroke="#60A5FA" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const GitPushArrowIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M4.2 11.8 11.8 4.2m0 0H6.4m5.4 0v5.4" stroke="#60A5FA" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const GitCommitIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M3.5 8.4 6.5 11.4 12.5 4.6" stroke="#60A5FA" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const RunPlayIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M4.5 3.3c0-.7.75-1.1 1.35-.73l7.3 4.65a.85.85 0 0 1 0 1.46l-7.3 4.65c-.6.37-1.35-.03-1.35-.73V3.3Z" fill="#59A869" />
  </svg>
);

export const DebugBugIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M8 5a2.8 2.8 0 0 0-2.8 2.8v3a2.8 2.8 0 0 0 5.6 0v-3A2.8 2.8 0 0 0 8 5Z" fill="#59A869" />
    <path d="M6.3 5a1.8 1.8 0 0 1 3.4 0M3 7.5h2.2M10.8 7.5H13M3 10.8h2.2M10.8 10.8H13M4.2 4.3l1.4 1.3M11.8 4.3l-1.4 1.3" stroke="#59A869" strokeWidth="1.25" strokeLinecap="round" />
  </svg>
);

export const StopSquareIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="3.5" y="3.5" width="9" height="9" rx="1.8" fill="#DB5860" />
  </svg>
);

export const RerunIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M13.3 8.2A5.3 5.3 0 1 1 8 2.7c1.8 0 3.4.9 4.4 2.3M13.3 2.7v3H10.3" stroke="#59A869" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const InspectionsCheckIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="5.8" stroke="#59A869" strokeWidth="1.25" />
    <path d="m5.5 8.1 1.7 1.7 3.3-3.5" stroke="#59A869" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const SplitRightIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="2" y="3" width="12" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.25" />
    <line x1="8" y1="3" x2="8" y2="13" stroke="currentColor" strokeWidth="1.2" />
  </svg>
);

export const ChevronDownIcon: React.FC<{ className?: string }> = ({ className = 'w-3 h-3' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M4.2 6.2 8 10l3.8-3.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
