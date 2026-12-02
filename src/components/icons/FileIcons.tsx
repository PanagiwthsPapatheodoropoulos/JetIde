import React from 'react';
import { useIconTheme, resolveIcon } from '../../utils/iconTheme';

type IconProps = { className?: string };

const JavaBadge: React.FC<{ bg: string; ring: string; children: React.ReactNode; className?: string }> = ({
  bg,
  ring,
  children,
  className = 'w-4 h-4',
}) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" shapeRendering="geometricPrecision">
    <circle cx="8" cy="8" r="6.75" fill={bg} stroke={ring} strokeWidth="0.7" />
    {children}
  </svg>
);

export const JavaClassIcon: React.FC<IconProps> = ({ className }) => (
  <JavaBadge className={className} bg="#3B82F6" ring="#60A5FA">
    <path d="M10.4 5.7A2.9 2.9 0 0 0 8.2 4.7C6.4 4.7 5.2 6 5.2 8s1.2 3.3 3 3.3c.9 0 1.7-.4 2.2-1" stroke="#FFF" strokeWidth="1.6" strokeLinecap="round" />
  </JavaBadge>
);

export const JavaInterfaceIcon: React.FC<IconProps> = ({ className }) => (
  <JavaBadge className={className} bg="#2E9D5C" ring="#4ADE80">
    <path d="M6.4 4.8h3.2M8 4.8v6.4M6.4 11.2h3.2" stroke="#FFF" strokeWidth="1.5" strokeLinecap="round" />
  </JavaBadge>
);

export const JavaEnumIcon: React.FC<IconProps> = ({ className }) => (
  <JavaBadge className={className} bg="#D97706" ring="#FBBF24">
    <path d="M10.1 4.9H6.2v6.2h3.9M6.2 8h3.1" stroke="#FFF" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </JavaBadge>
);

export const JavaRecordIcon: React.FC<IconProps> = ({ className }) => (
  <JavaBadge className={className} bg="#8B5CF6" ring="#A78BFA">
    <path d="M5.9 11.3V4.8h2.6a1.7 1.7 0 0 1 0 3.4H5.9m2.3 0 2.1 3.1" stroke="#FFF" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
  </JavaBadge>
);

export const JavaAnnotationIcon: React.FC<IconProps> = ({ className }) => (
  <JavaBadge className={className} bg="#B59F24" ring="#EAB308">
    <circle cx="8" cy="8" r="1.7" stroke="#FFF" strokeWidth="1.25" />
    <path d="M9.7 6.8v2.1c0 .7.6 1.1 1.2.9.9-.4 1.3-1.4 1.1-2.5-.3-1.8-1.9-3.1-3.9-3.1a4 4 0 0 0-4 4c0 2.3 1.8 4 4.1 4 1 0 2-.3 2.7-.9" stroke="#FFF" strokeWidth="1.15" strokeLinecap="round" />
  </JavaBadge>
);

export const PythonFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M7.9 1.5C4.7 1.5 4.8 2.9 4.8 2.9l0 1.4H8v.5H3.5C2.1 4.8 1.5 5.6 1.5 7.4c0 1.8.8 2 1.5 2h1.1V8c0-1.2 1-2.2 2.2-2.2h3c1 0 1.9-.8 1.9-1.8 0-1.4-.7-2.5-3.3-2.5ZM6.4 2.6a.65.65 0 1 1 0 1.3.65.65 0 0 1 0-1.3Z" fill="#3B82C4" />
    <path d="M8.1 14.5c3.2 0 3.1-1.4 3.1-1.4v-1.4H8v-.5h4.5c1.4 0 2-.8 2-2.6 0-1.8-.8-2-1.5-2h-1.1V8c0 1.2-1 2.2-2.2 2.2h-3c-1 0-1.9.8-1.9 1.8 0 1.4.7 2.5 3.3 2.5Zm1.5-1.1a.65.65 0 1 1 0-1.3.65.65 0 0 1 0 1.3Z" fill="#FACC15" />
  </svg>
);

export const TypeScriptIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.2" y="1.2" width="13.6" height="13.6" rx="2.8" fill="#2F74C0" />
    <path d="M3.4 6.2h4.2M5.5 6.2v5.4" stroke="#FFF" strokeWidth="1.45" strokeLinecap="round" />
    <path d="M12.4 7.1c-.4-.5-1-.8-1.7-.8-.9 0-1.5.5-1.5 1.2 0 .8.6 1.1 1.6 1.4 1 .3 1.7.6 1.7 1.5 0 .9-.8 1.4-1.8 1.4-.9 0-1.6-.3-2.1-.9" stroke="#FFF" strokeWidth="1.35" strokeLinecap="round" />
  </svg>
);

export const ReactFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="1.45" fill="#58D5F7" />
    <ellipse cx="8" cy="8" rx="6.4" ry="2.25" stroke="#58D5F7" strokeWidth="1.05" transform="rotate(30 8 8)" />
    <ellipse cx="8" cy="8" rx="6.4" ry="2.25" stroke="#58D5F7" strokeWidth="1.05" transform="rotate(90 8 8)" />
    <ellipse cx="8" cy="8" rx="6.4" ry="2.25" stroke="#58D5F7" strokeWidth="1.05" transform="rotate(150 8 8)" />
  </svg>
);

export const JavaScriptIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.2" y="1.2" width="13.6" height="13.6" rx="2.8" fill="#EAB308" />
    <path d="M6.6 5.9v4.1c0 1-.6 1.6-1.5 1.6-.6 0-1-.2-1.3-.6" stroke="#18191B" strokeWidth="1.45" strokeLinecap="round" />
    <path d="M12.3 7c-.3-.5-.9-.8-1.5-.8-.8 0-1.4.4-1.4 1.1 0 .7.6 1 1.5 1.3.9.3 1.5.6 1.5 1.4 0 .9-.7 1.4-1.7 1.4-.8 0-1.5-.3-1.9-.8" stroke="#18191B" strokeWidth="1.35" strokeLinecap="round" />
  </svg>
);

export const RustFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="5.3" stroke="#E06C44" strokeWidth="1.7" />
    <path d="M8 1.3v1.5M8 13.2v1.5M1.3 8h1.5M13.2 8h1.5M3.2 3.2l1.1 1.1M11.7 11.7l1.1 1.1M3.2 12.8l1.1-1.1M11.7 4.3l1.1-1.1" stroke="#E06C44" strokeWidth="1.4" strokeLinecap="round" />
    <circle cx="8" cy="8" r="3.9" fill="#23252A" />
    <path d="M6.4 10.6V5.5h2c.9 0 1.4.5 1.4 1.3 0 .8-.5 1.3-1.4 1.3H6.4m1.8 0 1.7 2.5" stroke="#F4D0B5" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const RubyFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <polygon points="4.2,2.5 11.8,2.5 14.6,6.2 8,14.2 1.4,6.2" fill="#E11D48" />
    <polygon points="4.2,2.5 8,6.2 1.4,6.2" fill="#FB7185" opacity="0.85" />
    <polygon points="11.8,2.5 8,6.2 14.6,6.2" fill="#BE123C" />
    <polygon points="4.2,2.5 11.8,2.5 8,6.2" fill="#FDA4AF" opacity="0.85" />
    <polygon points="1.4,6.2 8,6.2 8,14.2" fill="#9F1239" />
    <polygon points="14.6,6.2 8,6.2 8,14.2" fill="#881337" />
  </svg>
);

export const GoFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1" y="2.8" width="14" height="10.4" rx="2.8" fill="#00ADD8" />
    <path d="M6.9 6.3A2.1 2.1 0 0 0 5.3 5.6C4 5.6 3.1 6.6 3.1 8s.9 2.4 2.2 2.4c1.1 0 1.8-.6 1.9-1.7H5.5" stroke="#FFF" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    <ellipse cx="10.9" cy="8" rx="1.9" ry="2.35" stroke="#FFF" strokeWidth="1.35" />
  </svg>
);

export const CSharpIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M8 1.3 13.8 4.6v6.8L8 14.7 2.2 11.4V4.6L8 1.3Z" fill="#7C3AED" />
    <path d="M8.1 5.7a2.4 2.4 0 0 0-1.9-.9C4.7 4.8 3.7 6 3.7 8s1 3.2 2.5 3.2c.8 0 1.5-.3 1.9-.9" stroke="#FFF" strokeWidth="1.4" strokeLinecap="round" />
    <path d="M10.4 6.2v3.6M12.2 6.2v3.6M9.6 7.3h3.4M9.6 8.8h3.4" stroke="#DDD6FE" strokeWidth="1.05" strokeLinecap="round" />
  </svg>
);

export const CIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M8 1.3 13.8 4.6v6.8L8 14.7 2.2 11.4V4.6L8 1.3Z" fill="#0284C7" />
    <path d="M10.7 5.7A3 3 0 0 0 8.3 4.6C6.4 4.6 5 6 5 8s1.4 3.4 3.3 3.4c1 0 1.8-.4 2.4-1.1" stroke="#FFF" strokeWidth="1.55" strokeLinecap="round" />
  </svg>
);

export const CHeaderIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M8 1.3 13.8 4.6v6.8L8 14.7 2.2 11.4V4.6L8 1.3Z" fill="#B45309" />
    <path d="M5.7 5v6M10.3 5v6M5.7 8h4.6" stroke="#FFF" strokeWidth="1.55" strokeLinecap="round" />
  </svg>
);

export const CppIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M8 1.3 13.8 4.6v6.8L8 14.7 2.2 11.4V4.6L8 1.3Z" fill="#1D4ED8" />
    <path d="M7.3 5.7a2.4 2.4 0 0 0-1.9-.9C3.9 4.8 2.9 6 2.9 8s1 3.2 2.5 3.2c.8 0 1.5-.3 1.9-.9" stroke="#FFF" strokeWidth="1.4" strokeLinecap="round" />
    <path d="M9.6 6.8v2.4M8.4 8h2.4M12.4 6.8v2.4M11.2 8h2.4" stroke="#93C5FD" strokeWidth="1.15" strokeLinecap="round" />
  </svg>
);

export const CppHeaderIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M8 1.3 13.8 4.6v6.8L8 14.7 2.2 11.4V4.6L8 1.3Z" fill="#6D28D9" />
    <path d="M4.2 5.2v5.6M7.6 5.2v5.6M4.2 8h3.4" stroke="#FFF" strokeWidth="1.4" strokeLinecap="round" />
    <path d="M10.2 6.8v2.4M9 8h2.4M12.7 6.8v2.4M11.5 8h2.4" stroke="#FDE047" strokeWidth="1.15" strokeLinecap="round" />
  </svg>
);

export const KotlinIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <polygon points="2,2 14,2 8,8 14,14 2,14" fill="#7F52FF" />
    <polygon points="2,2 8.4,2 2,8.6" fill="#F97316" />
    <polygon points="8.4,2 14,2 2,14 2,8.6" fill="#C026D3" />
  </svg>
);

export const SwiftIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.2" y="1.2" width="13.6" height="13.6" rx="3" fill="#F05138" />
    <path d="M12.2 3.8c-.7 1.9-2.2 3.6-4.1 4.5 1.4.2 2.9-.2 3.7-1.1-1.3 2.3-3.7 3.7-6.3 4.1 1.8-.7 3.2-2 3.7-3.5-1.9 1.4-4.2 1.4-5.7.3 3.2.4 6-1.4 6.9-4.3z" fill="#FFF" />
  </svg>
);

export const PhpIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <ellipse cx="8" cy="8" rx="6.8" ry="4.6" fill="#6366F1" />
    <path d="M5.6 6.1 3.7 8l1.9 1.9M10.4 6.1 12.3 8l-1.9 1.9M8.7 5.7 7.3 10.3" stroke="#FFF" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const VueIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <polygon points="1.4,2.4 8,13.8 14.6,2.4 11.7,2.4 8,8.8 4.3,2.4" fill="#41B883" />
    <polygon points="4.3,2.4 8,8.8 11.7,2.4 9.5,2.4 8,5 6.5,2.4" fill="#35495E" />
  </svg>
);

export const SvelteIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="#FF3E00" />
    <path d="M10.8 5.2c-.5-.8-1.6-1.2-2.7-.9-1.3.4-1.9 1.8-1.1 2.8l1.4 1.8c.7.9.2 2-.9 2.2-1.1.3-2.1-.3-2.4-1.3" stroke="#FFF" strokeWidth="1.45" strokeLinecap="round" />
  </svg>
);

export const CssIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M2.6 1.8h10.8l-1 11L8 14.3l-4.4-1.5-1-11Z" fill="#2563EB" />
    <path d="M8 2.8v10.4l3.5-1.1.8-9.3H8Z" fill="#38BDF8" opacity="0.5" />
    <path d="M6.4 5.3v5.4M9.6 5.3v5.4M5 6.9h6M5 9.1h6" stroke="#FFF" strokeWidth="1.15" strokeLinecap="round" />
  </svg>
);

export const ScssIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="#DB2777" opacity="0.22" stroke="#F472B6" strokeWidth="1.1" />
    <path d="M10.4 5.7c-.4-.6-1.2-.9-2.1-.9-1.2 0-2 .6-2 1.4 0 .9.8 1.2 2 1.5 1.3.3 2.1.7 2.1 1.7 0 1-.9 1.7-2.3 1.7-1 0-1.9-.3-2.4-1" stroke="#F472B6" strokeWidth="1.45" strokeLinecap="round" />
  </svg>
);

export const NpmIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.5" y="2.2" width="13" height="11.6" rx="2.4" fill="#DC2626" />
    <path d="M4.2 10.8V5.2h3.6v5.6M7.8 5.2h4v5.6h-1.8V6.9" stroke="#FFF" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const LockFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M5.2 7V5.2a2.8 2.8 0 0 1 5.6 0V7" stroke="#9CA3AF" strokeWidth="1.4" strokeLinecap="round" />
    <rect x="3.2" y="7" width="9.6" height="6.8" rx="1.6" fill="#4B5563" stroke="#9CA3AF" strokeWidth="1" />
    <circle cx="8" cy="10.2" r="1" fill="#FCD34D" />
  </svg>
);

export const EslintIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <polygon points="8,1.5 13.8,4.8 13.8,11.2 8,14.5 2.2,11.2 2.2,4.8" fill="#4F46E5" />
    <polygon points="8,4.5 11.1,6.3 11.1,9.7 8,11.5 4.9,9.7 4.9,6.3" fill="#A5B4FC" />
  </svg>
);

export const ViteIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <polygon points="1.8,2.8 8,14.5 14.2,2.8 8,6" fill="#38BDF8" />
    <path d="M8.8 1.5 5.4 7.7h2.7L7.3 13l5-6H9.5l1.3-5.5H8.8Z" fill="#FACC15" />
  </svg>
);

export const PlaywrightIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M2 3.5c2-.8 4.2-.8 6 0v4.8c0 2.3-1.4 4.1-3 4.6-1.6-.5-3-2.3-3-4.6V3.5Z" fill="#22C55E" />
    <path d="M8.2 4.5c2-.7 4-.7 5.8 0v4.4c0 2.1-1.3 3.7-2.9 4.2-1.6-.5-2.9-2.1-2.9-4.2V4.5Z" fill="#EF4444" opacity="0.9" />
  </svg>
);

export const TsConfigIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M5.5 3.3c-.9 0-1.3.4-1.3 1.3v2c0 .7-.4 1.1-1 1.4.6.3 1 .7 1 1.4v2c0 .9.4 1.3 1.3 1.3" stroke="#60A5FA" strokeWidth="1.4" strokeLinecap="round" />
    <path d="M10.5 3.3c.9 0 1.3.4 1.3 1.3v2c0 .7.4 1.1 1 1.4-.6.3-1 .7-1 1.4v2c0 .9-.4 1.3-1.3 1.3" stroke="#60A5FA" strokeWidth="1.4" strokeLinecap="round" />
    <circle cx="8" cy="8" r="1.4" fill="#93C5FD" />
  </svg>
);

export const SqlIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <ellipse cx="8" cy="3.8" rx="5.2" ry="1.8" fill="#F59E0B" />
    <path d="M2.8 3.8v4.1c0 1 2.3 1.8 5.2 1.8s5.2-.8 5.2-1.8V3.8" stroke="#F59E0B" strokeWidth="1.25" />
    <path d="M2.8 7.9v4.2c0 1 2.3 1.8 5.2 1.8s5.2-.8 5.2-1.8V7.9" stroke="#FBBF24" strokeWidth="1.25" />
  </svg>
);

export const ShellIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.5" y="2" width="13" height="12" rx="2.4" fill="#272A30" stroke="#525866" strokeWidth="1" />
    <path d="M4.2 5.7 6.8 8 4.2 10.3M8.2 10.4h3.5" stroke="#4ADE80" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const YamlIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="2" y="2" width="12" height="12" rx="2.4" fill="#DC2626" opacity="0.16" stroke="#EF4444" strokeWidth="1" />
    <path d="M4.5 5.2h2.2M8.2 5.2h3.3M5.8 8h2M9.2 8h2.3M5.8 10.8h4.2" stroke="#F87171" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
);

export const TomlIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M4.6 3.2H2.8v9.6h1.8M11.4 3.2h1.8v9.6h-1.8" stroke="#9CA3AF" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M5.5 5.6h5M8 5.6v5.5" stroke="#FB923C" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const XmlFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M5.2 5 2.4 8l2.8 3M10.8 5l2.8 3-2.8 3M9.1 4.2 6.9 11.8" stroke="#FB923C" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const MavenIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M2.5 12V4.5l3.2 4.2 2.3-4.2 2.3 4.2 3.2-4.2V12" stroke="#F97316" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const DockerIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M14.5 7.7c-.3 0-.8.1-1.1.3-.4-.9-1.2-1.6-2.2-1.6h-.4c-.4-.6-1-.9-1.8-.9h-.2v1.9H2v.4c0 3.1 2.2 5.4 5.7 5.4 3.8 0 6.8-2.4 6.8-5.5Z" fill="#2496ED" />
    <rect x="4" y="4.8" width="1.7" height="1.5" rx="0.25" fill="#60A5FA" />
    <rect x="6.2" y="4.8" width="1.7" height="1.5" rx="0.25" fill="#60A5FA" />
    <rect x="8.4" y="4.8" width="1.7" height="1.5" rx="0.25" fill="#60A5FA" />
    <rect x="6.2" y="2.9" width="1.7" height="1.5" rx="0.25" fill="#93C5FD" />
  </svg>
);

export const GitIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M14.7 6.9 9.1 1.3a1 1 0 0 0-1.4 0L6.3 2.7l1.8 1.8a1.2 1.2 0 0 1 1.6 1.6l1.7 1.7a1.2 1.2 0 1 1-.8.8L9 7.1V11a1.2 1.2 0 1 1-1-.1V7a1.2 1.2 0 0 1-.6-1.6L5.7 3.6 1.3 8a1 1 0 0 0 0 1.4l5.6 5.6a1 1 0 0 0 1.4 0l6.4-6.4a1 1 0 0 0 0-1.7Z" fill="#F05032" />
  </svg>
);

export const MarkdownIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.2" y="2.6" width="13.6" height="10.8" rx="2" stroke="#60A5FA" strokeWidth="1.2" />
    <path d="M3.6 10.5V5.5l2 2.4 2-2.4v5M10.9 5.5v4.8m0 0L9.4 8.8m1.5 1.5 1.5-1.5" stroke="#60A5FA" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const JsonIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M5.7 3.2c-.9 0-1.3.4-1.3 1.3v2c0 .8-.4 1.2-1.1 1.5.7.3 1.1.7 1.1 1.5v2c0 .9.4 1.3 1.3 1.3" stroke="#FBBF24" strokeWidth="1.45" strokeLinecap="round" />
    <path d="M10.3 3.2c.9 0 1.3.4 1.3 1.3v2c0 .8.4 1.2 1.1 1.5-.7.3-1.1.7-1.1 1.5v2c0 .9-.4 1.3-1.3 1.3" stroke="#FBBF24" strokeWidth="1.45" strokeLinecap="round" />
  </svg>
);

export const EnvIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.8" y="2" width="12.4" height="12" rx="2.4" fill="#374151" stroke="#6B7280" strokeWidth="0.9" />
    <path d="M4.8 6.4h6.4M4.8 9.6h6.4" stroke="#FACC15" strokeWidth="1.45" strokeLinecap="round" />
  </svg>
);

export const PdfFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M3.2 2c0-.55.45-1 1-1h5.6L13 4.2V14c0 .55-.45 1-1 1H4.2c-.55 0-1-.45-1-1V2Z" fill="#B91C1C" />
    <path d="M9.8 1v3.2H13" fill="#FCA5A5" opacity="0.85" />
    <path d="M5.5 11.4c1.3-.3 3.7-2.2 2.9-4-.4-.9-1.3-.3-1.1.8.3 1.5 2.5 3.1 4 2.7.7-.2.5-1.2-.5-1.2-1.5 0-4.4 1.1-5.3 1.7Z" stroke="#FFF" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const ImageFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.6" y="2.4" width="12.8" height="11.2" rx="2.2" fill="#0F766E" stroke="#2DD4BF" strokeWidth="1" />
    <circle cx="5.4" cy="5.7" r="1.15" fill="#CCFBF1" />
    <path d="M3.1 11.6 6.2 8.2l2.1 2 2-2.6 2.6 4H3.1Z" fill="#5EEAD4" />
  </svg>
);

export const SvgFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.8" y="2" width="12.4" height="12" rx="2.2" fill="#451A03" stroke="#F59E0B" strokeWidth="1" />
    <path d="M4.2 11.4C5.4 6 10.6 10 11.8 4.6" stroke="#FBBF24" strokeWidth="1.25" strokeLinecap="round" />
    <rect x="3.2" y="10.4" width="2" height="2" rx="0.4" fill="#FDE68A" />
    <rect x="10.8" y="3.6" width="2" height="2" rx="0.4" fill="#FDE68A" />
  </svg>
);

export const ArchiveFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="2.2" y="2" width="11.6" height="12" rx="2" fill="#52525B" stroke="#A1A1AA" strokeWidth="0.9" />
    <path d="M8 2.5v7.5" stroke="#FDE047" strokeWidth="1.4" strokeDasharray="1.4 1.3" />
    <rect x="6.5" y="10.2" width="3" height="2.2" rx="0.6" fill="#FBBF24" />
  </svg>
);

export const MediaFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.6" y="2.4" width="12.8" height="11.2" rx="2.2" fill="#4C1D95" stroke="#A78BFA" strokeWidth="1" />
    <polygon points="6.5,5.3 11.2,8 6.5,10.7" fill="#EDE9FE" />
  </svg>
);

export const FontFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M3.2 12 6 4h1.1l2.8 8M4.2 9.4h4.7M11.6 12V7.2c0-.9.6-1.4 1.5-1.4h.5M11.6 9.5h2" stroke="#E879F9" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** Crisp text document icon with horizontal text lines. */
export const TextFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M3 2c0-.55.45-1 1-1h5.8L13.5 4.7V14c0 .55-.45 1-1 1H4c-.55 0-1-.45-1-1V2Z" fill="#4E535C" />
    <path d="M9.8 1v3.7h3.7" fill="#7C828D" />
    <rect x="5" y="7" width="6" height="1.15" rx="0.55" fill="#D1D5DB" />
    <rect x="5" y="9.5" width="6" height="1.15" rx="0.55" fill="#D1D5DB" />
    <rect x="5" y="12" width="3.8" height="1.15" rx="0.55" fill="#D1D5DB" />
  </svg>
);

/** Properties / configuration file icon with settings sliders. */
export const PropertiesFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M3 2c0-.55.45-1 1-1h5.8L13.5 4.7V14c0 .55-.45 1-1 1H4c-.55 0-1-.45-1-1V2Z" fill="#3B5578" />
    <path d="M9.8 1v3.7h3.7" fill="#6384B0" />
    <line x1="5" y1="7" x2="11.4" y2="7" stroke="#CBD5E1" strokeWidth="1.15" strokeLinecap="round" />
    <circle cx="7" cy="7" r="1.25" fill="#FCD34D" />
    <line x1="5" y1="9.8" x2="11.4" y2="9.8" stroke="#CBD5E1" strokeWidth="1.15" strokeLinecap="round" />
    <circle cx="9.6" cy="9.8" r="1.25" fill="#FCD34D" />
    <line x1="5" y1="12.6" x2="11.4" y2="12.6" stroke="#CBD5E1" strokeWidth="1.15" strokeLinecap="round" />
    <circle cx="6.5" cy="12.6" r="1.25" fill="#FCD34D" />
  </svg>
);

/** HTML5 shield icon with crisp angle brackets. */
export const HtmlFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M2.5 1.8h11l-1 11L8 14.3l-4.5-1.5-1-11Z" fill="#EA580C" />
    <path d="M8 2.8v10.4l3.5-1.1.8-9.3H8Z" fill="#F97316" />
    <path d="M5.8 5.6 4.2 7.8l1.6 2.2M10.2 5.6l1.6 2.2-1.6 2.2M8.7 5.2 7.3 10.4" stroke="#FFF" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const FolderShape: React.FC<{ className?: string; fill: string; open?: boolean; mark?: React.ReactNode }> = ({
  className = 'w-4 h-4',
  fill,
  open,
  mark,
}) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    {open ? (
      <>
        <path d="M1.5 4a1 1 0 0 1 1-1h3.1l1.2 1.4h6.7a1 1 0 0 1 1 1V6.5H1.5V4Z" fill={fill} opacity=".62" />
        <path d="M1.2 6.5h13.6a.5.5 0 0 1 .5.6l-1.1 5.6a1 1 0 0 1-1 .8H2.8a1 1 0 0 1-1-.8L.7 7.1a.5.5 0 0 1 .5-.6Z" fill={fill} />
      </>
    ) : (
      <path d="M1.5 3.5a1 1 0 0 1 1-1h3.1l1.3 1.5h6.6a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-9Z" fill={fill} />
    )}
    {mark}
  </svg>
);

export const FolderIcon: React.FC<{ open?: boolean; className?: string }> = ({ open = false, className }) => (
  <FolderShape className={className} open={open} fill="#8A92A5" />
);

/** Folder inside a Java/Kotlin source root: IntelliJ's "package" folder. */
export const PackageFolderIcon: React.FC<{ className?: string; open?: boolean }> = ({ className, open }) => (
  <FolderShape
    className={className}
    open={open}
    fill="#5B8DEF"
    mark={
      <>
        <circle cx="5.6" cy="10.2" r="1" fill="#fff" opacity=".95" />
        <circle cx="8.2" cy="10.2" r="1" fill="#fff" opacity=".95" />
        <circle cx="10.8" cy="10.2" r="1" fill="#fff" opacity=".95" />
      </>
    }
  />
);

/** src/main/java (blue) and src/test/java (green). */
export const SourceRootIcon: React.FC<{ className?: string; test?: boolean; open?: boolean }> = ({ className, test, open }) => (
  <FolderShape
    className={className}
    open={open}
    fill={test ? '#59A869' : '#4E8FEF'}
    mark={<rect x="9.4" y="8" width="3.6" height="3.6" rx=".7" fill="#fff" opacity=".92" />}
  />
);

/** src/main/resources and src/test/resources (amber/gold). */
export const ResourceRootIcon: React.FC<{ className?: string; test?: boolean; open?: boolean }> = ({ className, test, open }) => (
  <FolderShape
    className={className}
    open={open}
    fill={test ? '#C5963E' : '#D69E3D'}
    mark={<rect x="9.4" y="8" width="3.6" height="3.6" rx=".7" fill="#fff" opacity=".92" />}
  />
);

export const DefaultFileIcon: React.FC<IconProps> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M3.2 2c0-.55.45-1 1-1H10l3.5 3.5V14c0 .55-.45 1-1 1H4.2c-.55 0-1-.45-1-1V2Z" fill="#52565E" />
    <path d="M10 1v3.5h3.5" fill="#7D828C" />
  </svg>
);

const VectorGlyphBadge: React.FC<{ color: string; stroke?: string; glyph: React.ReactNode; className?: string }> = ({
  color,
  stroke,
  glyph,
  className = 'w-4 h-4',
}) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1.5" y="1.5" width="13" height="13" rx="2.6" fill={color} stroke={stroke} strokeWidth={stroke ? 1 : 0} />
    {glyph}
  </svg>
);

const DartIcon = () => (
  <VectorGlyphBadge color="#0284C7" glyph={<polygon points="5,4.2 11.5,6.2 9.5,11.5 4.2,8" fill="#BAE6FD" />} />
);
const LuaIcon = () => (
  <VectorGlyphBadge color="#1E3A8A" glyph={<><circle cx="7.4" cy="8.6" r="3.4" fill="#93C5FD" /><circle cx="11.3" cy="4.7" r="1.2" fill="#FFF" /></>} />
);
const ScalaIcon = () => (
  <VectorGlyphBadge color="#DC2626" glyph={<path d="M4.5 5.4 11.5 4v1.7L4.5 7.1V5.4Zm0 3.2 7-1.4v1.7l-7 1.4V8.6Z" fill="#FFF" />} />
);
const GradleIcon = () => (
  <VectorGlyphBadge color="#0F766E" glyph={<path d="M4.5 9.5c0-2.1 1.6-3.7 3.7-3.7 1.3 0 2.3.5 3 1.4l-1.3.9c-.4-.5-1-.8-1.7-.8-1.2 0-2 .9-2 2.2s.8 2.2 2 2.2c.8 0 1.4-.4 1.6-1.1H8.2V9.3h3.2c0 2.2-1.3 3.7-3.2 3.7-2.1 0-3.7-1.5-3.7-3.5Z" fill="#CCFBF1" />} />
);
const GraphqlIcon = () => (
  <VectorGlyphBadge color="#9D174D" glyph={<><polygon points="8,3.6 11.8,5.8 11.8,10.2 8,12.4 4.2,10.2 4.2,5.8" stroke="#F9A8D4" strokeWidth="1.05" /><circle cx="8" cy="3.6" r="1" fill="#FFF" /><circle cx="11.8" cy="10.2" r="1" fill="#FFF" /><circle cx="4.2" cy="10.2" r="1" fill="#FFF" /></>} />
);
const PrismaIcon = () => (
  <VectorGlyphBadge color="#312E81" glyph={<polygon points="8,3.3 12.2,11.6 6.2,12.6 3.8,9.8" stroke="#A5B4FC" strokeWidth="1.25" strokeLinejoin="round" />} />
);
const ProtoIcon = () => (
  <VectorGlyphBadge color="#1E40AF" glyph={<path d="M8 3.6 12 5.9v4.2L8 12.4 4 10.1V5.9L8 3.6Zm0 0v4.4m4-2.1L8 8 4 5.9" stroke="#93C5FD" strokeWidth="1.05" strokeLinejoin="round" />} />
);

const JAVA_PACKAGE_DIR = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;       // com.acme.app

/** Wraps the built-in icon: an installed VS Code "File Icon Theme" overrides it, otherwise the built-in is used. */
type ThemedProps = { name: string; isDir: boolean; open: boolean; javaKind?: string; fullPath?: string };
const ThemedFileIcon = React.memo(function ThemedFileIcon({ name, isDir, open, javaKind, fullPath }: ThemedProps) {
  const theme = useIconTheme();
  const [broken, setBroken] = React.useState<string | null>(null);
  const icon = theme ? resolveIcon(theme, name, isDir, open) : null;
  if (icon?.type === 'image' && icon.url !== broken) {
    return <img src={icon.url} alt="" draggable={false} decoding="async" onError={() => setBroken(icon.url)} className="w-4 h-4 shrink-0 object-contain" />;
  }
  if (icon?.type === 'glyph') {
    const g = icon.glyph;
    return (
      <span aria-hidden className="w-4 h-4 shrink-0 inline-flex items-center justify-center overflow-hidden leading-none select-none" style={{ fontSize: 16 }}>
        <span style={{ fontFamily: `"${g.fontId}", monospace`, color: g.fontColor, fontSize: g.fontSize, lineHeight: 1 }}>{g.fontCharacter}</span>
      </span>
    );
  }
  return <>{getBuiltinFileIcon(name, isDir, open, javaKind, fullPath)}</>;
});

export function getFileIcon(fileName: string, isDir = false, open = false, javaKind?: string, fullPath?: string) {
  return <ThemedFileIcon name={fileName} isDir={isDir} open={open} javaKind={javaKind} fullPath={fullPath} />;
}

const SRC_ROOT = /[\\/]src[\\/](main|test)[\\/](java|kotlin|scala)$/i;
const RES_ROOT = /[\\/]src[\\/](main|test)[\\/]resources$/i;
const IN_SRC = /[\\/]src[\\/](main|test)[\\/](java|kotlin|scala)[\\/]/i;

function getBuiltinFileIcon(fileName: string, isDir = false, open = false, javaKind?: string, fullPath?: string) {
  if (isDir) {
    if (fullPath) {
      const srcMatch = SRC_ROOT.exec(fullPath);
      if (srcMatch) return <SourceRootIcon test={srcMatch[1].toLowerCase() === 'test'} open={open} />;
      const resMatch = RES_ROOT.exec(fullPath);
      if (resMatch) return <ResourceRootIcon test={resMatch[1].toLowerCase() === 'test'} open={open} />;
      if (IN_SRC.test(fullPath)) return <PackageFolderIcon open={open} />;
    }
    if (JAVA_PACKAGE_DIR.test(fileName)) return <PackageFolderIcon open={open} />;
    return <FolderIcon open={open} />;
  }

  const lower = fileName.toLowerCase();

  // 1. Exact & pattern config file matches
  if (lower === 'package.json') return <NpmIcon />;
  if (lower === 'package-lock.json' || lower === 'cargo.lock' || lower === 'yarn.lock' || lower === 'pnpm-lock.yaml' || lower.endsWith('.lock')) return <LockFileIcon />;
  if (lower.startsWith('vite.config.')) return <ViteIcon />;
  if (lower.startsWith('eslint.config.') || lower.startsWith('.eslintrc')) return <EslintIcon />;
  if (lower.startsWith('tsconfig') && lower.endsWith('.json')) return <TsConfigIcon />;
  if (lower.startsWith('playwright.config.')) return <PlaywrightIcon />;
  if (lower === 'pom.xml' || lower.includes('mvn')) return <MavenIcon />;
  if (lower.startsWith('.env')) return <EnvIcon />;
  if (lower === 'dockerfile' || lower.includes('docker-compose') || lower.endsWith('.dockerfile')) return <DockerIcon />;
  if (lower.startsWith('.git')) return <GitIcon />;
  if (lower === 'gemfile' || lower.endsWith('.gemspec')) return <RubyFileIcon />;

  const ext = fileName.split('.').pop()?.toLowerCase() || '';

  switch (ext) {
    case 'pdf':
      return <PdfFileIcon />;
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'gif':
    case 'webp':
    case 'ico':
    case 'bmp':
    case 'avif':
      return <ImageFileIcon />;
    case 'svg':
      return <SvgFileIcon />;
    case 'mp3':
    case 'wav':
    case 'ogg':
    case 'flac':
    case 'mp4':
    case 'webm':
    case 'mov':
      return <MediaFileIcon />;
    case 'zip':
    case 'tar':
    case 'gz':
    case '7z':
    case 'rar':
    case 'jar':
    case 'war':
      return <ArchiveFileIcon />;
    case 'woff':
    case 'woff2':
    case 'ttf':
    case 'otf':
      return <FontFileIcon />;
    case 'java':
      switch (javaKind) {
        case 'interface': return <JavaInterfaceIcon />;
        case 'enum': return <JavaEnumIcon />;
        case 'record': return <JavaRecordIcon />;
        case 'annotation': return <JavaAnnotationIcon />;
        default: return <JavaClassIcon />;
      }
    case 'class':
      return <JavaClassIcon />;
    case 'py':
    case 'pyw':
    case 'ipynb':
      return <PythonFileIcon />;
    case 'tsx':
    case 'jsx':
      return <ReactFileIcon />;
    case 'ts':
    case 'mts':
    case 'cts':
      return <TypeScriptIcon />;
    case 'js':
    case 'mjs':
    case 'cjs':
      return <JavaScriptIcon />;
    case 'rs':
      return <RustFileIcon />;
    case 'rb':
    case 'ru':
    case 'rake':
      return <RubyFileIcon />;
    case 'go':
      return <GoFileIcon />;
    case 'cs':
      return <CSharpIcon />;
    case 'c':
      return <CIcon />;
    case 'h':
    case 'hh':
      return <CHeaderIcon />;
    case 'cpp':
    case 'cc':
    case 'cxx':
      return <CppIcon />;
    case 'hpp':
    case 'hxx':
    case 'inl':
      return <CppHeaderIcon />;
    case 'kt':
    case 'kts':
      return <KotlinIcon />;
    case 'swift':
      return <SwiftIcon />;
    case 'php':
      return <PhpIcon />;
    case 'vue':
      return <VueIcon />;
    case 'svelte':
      return <SvelteIcon />;
    case 'css':
      return <CssIcon />;
    case 'scss':
    case 'sass':
    case 'less':
      return <ScssIcon />;
    case 'xml':
    case 'xhtml':
      return <XmlFileIcon />;
    case 'toml':
      return <TomlIcon />;
    case 'md':
    case 'markdown':
    case 'mdx':
      return <MarkdownIcon />;
    case 'json':
    case 'jsonc':
      return <JsonIcon />;
    case 'sql':
    case 'sqlite':
    case 'db':
      return <SqlIcon />;
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'ps1':
    case 'bat':
    case 'cmd':
      return <ShellIcon />;
    case 'yml':
    case 'yaml':
      return <YamlIcon />;
    case 'env':
      return <EnvIcon />;
    case 'html':
    case 'htm':
      return <HtmlFileIcon />;
    case 'txt':
    case 'log':
    case 'csv':
      return <TextFileIcon />;
    case 'properties':
    case 'conf':
    case 'config':
    case 'cfg':
    case 'ini':
      return <PropertiesFileIcon />;
    case 'dart':
      return <DartIcon />;
    case 'lua':
      return <LuaIcon />;
    case 'scala':
      return <ScalaIcon />;
    case 'gradle':
      return <GradleIcon />;
    case 'graphql':
    case 'gql':
      return <GraphqlIcon />;
    case 'prisma':
      return <PrismaIcon />;
    case 'proto':
      return <ProtoIcon />;
    default:
      return <DefaultFileIcon />;
  }
}
