import React from 'react';

// JetIDE mark: authentic JetBrains-inspired geometric enterprise mark
export const JetIDELogo: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => {
  const clipId = `jetide-clip-${React.useId().replace(/:/g, '')}`;
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="JetIDE">
      <defs>
        <clipPath id={clipId}>
          <rect width="20" height="20" rx="4.5" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <rect width="20" height="20" fill="#18191D" />
        {/* Layered JetBrains geometric brand facets */}
        <polygon points="11,0 20,0 20,9" fill="#087CFA" />
        <polygon points="15,0 20,0 20,5" fill="#38EF7D" opacity="0.85" />
        <polygon points="0,9 12,20 0,20" fill="#FE2857" opacity="0.95" />
        <polygon points="0,13 8,20 0,20" fill="#FC801D" />
        <rect width="20" height="20" fill="#141518" fillOpacity="0.45" />
      </g>
      <rect x="0.5" y="0.5" width="19" height="19" rx="4" stroke="#2F3339" strokeWidth="1" />
      {/* Precision white geometric J */}
      <path
        d="M7 5.2 H11 V11.8 C11 13.5 9.7 14.8 7.8 14.8 C6.4 14.8 5.4 14.1 4.9 13.1"
        stroke="#FFFFFF"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      {/* Signature JetBrains terminal prompt caret */}
      <rect x="12.2" y="13.2" width="4.2" height="1.8" rx="0.5" fill="#3574F0" />
    </svg>
  );
};

// Git Branch Icon (JetBrains New UI style)
export const GitBranchIcon: React.FC<{ className?: string }> = ({ className = "w-3.5 h-3.5" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="5" cy="4" r="2" stroke="currentColor" strokeWidth="1.5"/>
    <circle cx="11" cy="6" r="2" stroke="currentColor" strokeWidth="1.5"/>
    <circle cx="5" cy="12" r="2" stroke="currentColor" strokeWidth="1.5"/>
    <path d="M5 6V10M5 6C5 7.5 7 8 9 8C10.5 8 11 7 11 8V8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
  </svg>
);

// Diagonal Git Pull Arrow (Downward angled towards bottom-left)
export const GitPullArrowIcon: React.FC<{ className?: string }> = ({ className = "w-3.5 h-3.5" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M12 4L4 12M4 12H10M4 12V6" stroke="#4B8BF4" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
);

// Diagonal Git Push Arrow (Upward angled towards top-right)
export const GitPushArrowIcon: React.FC<{ className?: string }> = ({ className = "w-3.5 h-3.5" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M4 12L12 4M12 4H6M12 4V10" stroke="#4B8BF4" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
);

// Git Commit Checkmark Icon
export const GitCommitIcon: React.FC<{ className?: string }> = ({ className = "w-3.5 h-3.5" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M3.5 8.5L6.5 11.5L12.5 4.5" stroke="#4B8BF4" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
);

// Green Run Triangle (JetBrains signature play button)
export const RunPlayIcon: React.FC<{ className?: string }> = ({ className = "w-3.5 h-3.5" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M4.5 3.2C4.5 2.5 5.3 2.1 5.9 2.5L13.2 7.3C13.8 7.7 13.8 8.6 13.2 9.0L5.9 13.8C5.3 14.2 4.5 13.8 4.5 13.0V3.2Z" fill="#59A869"/>
  </svg>
);

// Green Debug Insect (JetBrains signature bug icon)
export const DebugBugIcon: React.FC<{ className?: string }> = ({ className = "w-3.5 h-3.5" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M8 5C6.3 5 5 6.3 5 8V11C5 12.7 6.3 14 8 14C9.7 14 11 12.7 11 11V8C11 6.3 9.7 5 8 5Z" fill="#59A869"/>
    <path d="M8 2V4M3 7H5M11 7H13M3 11H5M11 11H13M4 4.5L5.5 6M12 4.5L10.5 6" stroke="#59A869" strokeWidth="1.3" strokeLinecap="round"/>
  </svg>
);

// Red Stop Square (JetBrains signature stop button)
export const StopSquareIcon: React.FC<{ className?: string }> = ({ className = "w-3.5 h-3.5" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="#DB5860"/>
  </svg>
);

// Rerun Curved Arrow
export const RerunIcon: React.FC<{ className?: string }> = ({ className = "w-3.5 h-3.5" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M13.5 8C13.5 11 11 13.5 8 13.5C5 13.5 2.5 11 2.5 8C2.5 5 5 2.5 8 2.5C10.5 2.5 12.2 4 12.8 5.5M13.5 2.5V6H10" stroke="#59A869" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
);

// Code Inspections Passed Green Checkmark
export const InspectionsCheckIcon: React.FC<{ className?: string }> = ({ className = "w-3.5 h-3.5" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="6" stroke="#59A869" strokeWidth="1.2"/>
    <path d="M5.5 8L7.2 9.8L10.5 6.2" stroke="#59A869" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
);

// Split Editor Right Icon
export const SplitRightIcon: React.FC<{ className?: string }> = ({ className = "w-3.5 h-3.5" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="2" y="3" width="12" height="10" rx="1" stroke="currentColor" strokeWidth="1.2"/>
    <line x1="8" y1="3" x2="8" y2="13" stroke="currentColor" strokeWidth="1.2"/>
  </svg>
);

// Chevron Down
export const ChevronDownIcon: React.FC<{ className?: string }> = ({ className = "w-3 h-3" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M4 6L8 10L12 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
);
