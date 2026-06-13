import React from 'react';
import { useIconTheme, resolveIcon } from '../../utils/iconTheme';

// Authentic JetBrains file type SVG icons
export const JavaClassIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="7" fill="#4B8BF4"/>
    <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="10" fontWeight="bold" fontFamily="sans-serif">C</text>
  </svg>
);

export const JavaInterfaceIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="7" fill="#2E7D32"/>
    <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="10" fontWeight="bold" fontFamily="sans-serif">I</text>
  </svg>
);

export const JavaEnumIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="7" fill="#E65100"/>
    <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="10" fontWeight="bold" fontFamily="sans-serif">E</text>
  </svg>
);

export const JavaRecordIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="7" fill="#7B1FA2"/>
    <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="10" fontWeight="bold" fontFamily="sans-serif">R</text>
  </svg>
);

export const JavaAnnotationIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="7" fill="#BBB529"/>
    <text x="8" y="11.5" textAnchor="middle" fill="white" fontSize="9" fontWeight="bold" fontFamily="sans-serif">@</text>
  </svg>
);

export const PythonFileIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M7.9 1.5C4.7 1.5 4.8 2.9 4.8 2.9L4.8 4.3H8V4.8H3.5C2.1 4.8 1.5 5.6 1.5 7.4C1.5 9.2 2.3 9.4 3 9.4H4.1V8C4.1 6.8 5.1 5.8 6.3 5.8H9.3C10.3 5.8 11.2 5 11.2 4C11.2 2.6 10.5 1.5 7.9 1.5ZM6.4 2.6C6.7 2.6 7 2.9 7 3.2C7 3.6 6.7 3.9 6.4 3.9C6 3.9 5.8 3.6 5.8 3.2C5.8 2.9 6.1 2.6 6.4 2.6Z" fill="#387EB8"/>
    <path d="M8.1 14.5C11.3 14.5 11.2 13.1 11.2 13.1L11.2 11.7H8V11.2H12.5C13.9 11.2 14.5 10.4 14.5 8.6C14.5 6.8 13.7 6.6 13 6.6H11.9V8C11.9 9.2 10.9 10.2 9.7 10.2H6.7C5.7 10.2 4.8 11 4.8 12C4.8 13.4 5.5 14.5 8.1 14.5ZM9.6 13.4C9.3 13.4 9 13.1 9 12.8C9 12.4 9.3 12.1 9.6 12.1C10 12.1 10.2 12.4 10.2 12.8C10.2 13.1 9.9 13.4 9.6 13.4Z" fill="#FFE052"/>
  </svg>
);

export const TypeScriptIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect width="16" height="16" rx="3" fill="#3178C6"/>
    <path d="M3.2 4.4h5.4v1.3H6.7v6H5.2v-6H3.2V4.4z" fill="#FFFFFF"/>
    <path d="M12.6 5.8c-.4-.3-1-.5-1.6-.5-.7 0-1.1.3-1.1.7 0 .5.5.8 1.3 1 1.3.4 2 1 2 2.1 0 1.3-1 2.2-2.6 2.2-.9 0-1.6-.3-2.1-.6l.4-1.2c.5.3 1.1.5 1.7.5.7 0 1.2-.4 1.2-.8 0-.5-.4-.8-1.3-1.1-1.2-.4-1.9-.8-1.9-1.9 0-1.2.9-2 2.4-2 .8 0 1.5.2 1.9.4l-.3 1.2z" fill="#FFFFFF"/>
  </svg>
);

export const ReactFileIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="1.6" fill="#61DAFB"/>
    <ellipse cx="8" cy="8" rx="6.5" ry="2.3" stroke="#61DAFB" strokeWidth="1" transform="rotate(30 8 8)"/>
    <ellipse cx="8" cy="8" rx="6.5" ry="2.3" stroke="#61DAFB" strokeWidth="1" transform="rotate(90 8 8)"/>
    <ellipse cx="8" cy="8" rx="6.5" ry="2.3" stroke="#61DAFB" strokeWidth="1" transform="rotate(150 8 8)"/>
  </svg>
);

export const JavaScriptIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect width="16" height="16" rx="2" fill="#F7DF1E"/>
    <text x="8" y="11.5" textAnchor="middle" fill="#000" fontSize="9" fontWeight="bold" fontFamily="sans-serif">JS</text>
  </svg>
);

export const RustFileIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="8" cy="8" r="6.2" fill="#DEA584" stroke="#CE412B" strokeWidth="1.2" />
    <circle cx="8" cy="8" r="4.2" fill="#201C1A" />
    <path d="M8 1.4v1.2M8 13.4v1.2M1.4 8h1.2M13.4 8h1.2M3.3 3.3l.9.9M11.8 11.8l.9.9M3.3 12.7l.9-.9M11.8 4.2l.9-.9" stroke="#CE412B" strokeWidth="1.3" strokeLinecap="round" />
    <text x="8" y="10.8" textAnchor="middle" fill="#FFFFFF" fontSize="7.5" fontWeight="bold" fontFamily="sans-serif">R</text>
  </svg>
);

export const RubyFileIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <polygon points="4,2.5 12,2.5 15,6.5 8,14.5 1,6.5" fill="#E0115F" />
    <polygon points="4,2.5 8,6.5 1,6.5" fill="#FF4D6D" opacity="0.65" />
    <polygon points="12,2.5 8,6.5 15,6.5" fill="#C9184A" />
    <polygon points="4,2.5 12,2.5 8,6.5" fill="#FF758F" />
    <polygon points="1,6.5 8,6.5 8,14.5" fill="#A4133C" />
    <polygon points="15,6.5 8,6.5 8,14.5" fill="#590D22" />
  </svg>
);

export const GoFileIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="0.5" y="2" width="15" height="12" rx="2.5" fill="#00ADD8"/>
    <text x="8" y="11" textAnchor="middle" fill="white" fontSize="8.5" fontWeight="bold" fontFamily="sans-serif">GO</text>
  </svg>
);

export const CSharpIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <polygon points="8,1.2 14.5,4.8 14.5,12.2 8,15.5 1.5,12.2 1.5,4.8" fill="#68217A"/>
    <text x="8" y="11.2" textAnchor="middle" fill="white" fontSize="7.5" fontWeight="bold" fontFamily="sans-serif">C#</text>
  </svg>
);

export const CIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M8 1.2l5.8 3.3v7l-5.8 3.3-5.8-3.3v-7L8 1.2z" fill="#00599C" stroke="#004482" strokeWidth="0.6"/>
    <path d="M8 2.2l4.8 2.8v5.9L8 13.8l-4.8-2.8V5L8 2.2z" fill="#035388"/>
    <path d="M10.8 5.8c-.6-.6-1.5-1-2.6-1-2 0-3.4 1.4-3.4 3.4s1.4 3.4 3.4 3.4c1.1 0 2-.4 2.6-1l-1-1c-.4.4-.9.6-1.6.6-1.2 0-2-1-2-2s.8-2 2-2c.7 0 1.2.2 1.6.6l1-1z" fill="#FFFFFF"/>
    <circle cx="12" cy="4.2" r="1.1" fill="#00D2FF"/>
  </svg>
);

export const CHeaderIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M8 1.2l5.8 3.3v7l-5.8 3.3-5.8-3.3v-7L8 1.2z" fill="#935700" stroke="#7A4500" strokeWidth="0.6"/>
    <path d="M8 2.2l4.8 2.8v5.9L8 13.8l-4.8-2.8V5L8 2.2z" fill="#B26B00"/>
    <path d="M5.5 4.8h1.6v2.5h2V4.8h1.6v6.4h-1.6V8.6h-2v2.6H5.5V4.8z" fill="#FFFFFF"/>
    <circle cx="12" cy="4.2" r="1.1" fill="#FFD54F"/>
  </svg>
);

export const CppIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1" y="1.5" width="14" height="13" rx="3" fill="#004482" stroke="#00599C" strokeWidth="0.8"/>
    <path d="M7 5.2c-.5-.4-1.2-.6-2-.6-1.7 0-2.8 1.2-2.8 3s1.1 3 2.8 3c.8 0 1.5-.2 2-.6l-.7-.9c-.4.3-.8.4-1.3.4-1 0-1.6-.7-1.6-1.9 0-1.1.6-1.9 1.6-1.9.5 0 .9.1 1.3.4l.7-.9z" fill="#FFFFFF"/>
    <path d="M9.2 6.5h1v1.3h1.3v1H10.2v1.3h-1V8.8H7.9v-1h1.3V6.5z" fill="#00D2FF"/>
    <path d="M12.6 6.5h1v1.3h1.3v1h-1.3v1.3h-1V8.8h-1.3v-1h1.3V6.5z" fill="#00D2FF"/>
  </svg>
);

export const CppHeaderIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1" y="1.5" width="14" height="13" rx="3" fill="#5E35B1" stroke="#7E57C2" strokeWidth="0.8"/>
    <path d="M3.8 4.8h1.4v2.3h1.8V4.8h1.4v6.4H7V8.4H5.2v2.8H3.8V4.8z" fill="#FFFFFF"/>
    <path d="M10.2 5.6h.8v1.1h1.1v.8h-1.1v1.1h-.8V7.5H9.1v-.8h1.1V5.6z" fill="#FFD54F"/>
    <path d="M12.8 7.4h.8v1.1h1.1v.8h-1.1v1.1h-.8V9.3h-1.1v-.8h1.1V7.4z" fill="#FFD54F"/>
  </svg>
);

export const KotlinIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <polygon points="1,1 15,1 8,8 1,1" fill="#7F52FF"/>
    <polygon points="1,15 15,1 8,8 1,15" fill="#C711E1"/>
    <polygon points="1,1 8,8 1,15" fill="#E4485D"/>
  </svg>
);

export const SwiftIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect width="16" height="16" rx="3" fill="#FA7343"/>
    <path d="M12.5 3.5c-.8 2-2.5 3.8-4.5 4.8 1.5.2 3.2-.2 4-1.2-1.5 2.5-4 4-6.8 4.4 2-.8 3.5-2.2 4-3.8-2 1.5-4.5 1.5-6.2.3 3.5.5 6.5-1.5 7.5-4.5z" fill="white"/>
  </svg>
);

export const PhpIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <ellipse cx="8" cy="8" rx="7.5" ry="5.5" fill="#777BB4"/>
    <text x="8" y="10.5" textAnchor="middle" fill="white" fontSize="6.5" fontWeight="bold" fontFamily="sans-serif">php</text>
  </svg>
);

export const VueIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <polygon points="1,2 8,14 15,2 11.5,2 8,8 4.5,2" fill="#42B883"/>
    <polygon points="4.5,2 8,8 11.5,2 8.5,2 8,3 7.5,2" fill="#35495E"/>
  </svg>
);

export const SvelteIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect width="16" height="16" rx="2.5" fill="#FF3E00"/>
    <path d="M11.5 5.5c-.5-1-1.8-1.5-3-1.2-1.5.4-2.2 2-1.3 3.2l1.6 2c.8 1 .2 2.2-1 2.5-1.2.3-2.3-.3-2.6-1.5" stroke="white" strokeWidth="1.5" strokeLinecap="round" fill="none"/>
  </svg>
);

export const CssIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M2.5 1.5L3.6 13.8L8 15L12.4 13.8L13.5 1.5H2.5Z" fill="#1572B6" />
    <path d="M8 2.6V13.9L11.5 12.9L12.4 2.6H8Z" fill="#33A9DC" />
    <text x="8" y="10.5" textAnchor="middle" fill="white" fontSize="6.5" fontWeight="bold" fontFamily="sans-serif">CSS</text>
  </svg>
);

export const ScssIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect width="16" height="16" rx="2.5" fill="#CF649A"/>
    <text x="8" y="11" textAnchor="middle" fill="white" fontSize="6.5" fontWeight="bold" fontFamily="sans-serif">Sass</text>
  </svg>
);

export const NpmIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1" y="3.5" width="14" height="9" rx="1.5" fill="#CB3837" />
    <text x="8" y="10" textAnchor="middle" fill="white" fontSize="6.5" fontWeight="bold" fontFamily="sans-serif">npm</text>
  </svg>
);

export const EslintIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <polygon points="8,1.5 14,5 14,11 8,14.5 2,11 2,5" fill="#4B32C3" />
    <circle cx="8" cy="8" r="2.4" fill="#8080F2" />
  </svg>
);

export const ViteIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <polygon points="1.5,2.5 8,15 8.5,8 14.5,2.5 8,7" fill="#41D1FF" />
    <polygon points="8.5,1 4.5,8 8,8 7,14 13.5,6.5 9.5,6.5" fill="#FFD025" />
  </svg>
);

export const PlaywrightIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect width="16" height="16" rx="2.5" fill="#2EAD33"/>
    <circle cx="6" cy="7.5" r="3" fill="#E24A4A"/>
    <circle cx="10" cy="7.5" r="3" fill="#2EAD33"/>
    <text x="8" y="13.5" textAnchor="middle" fill="white" fontSize="5" fontWeight="bold" fontFamily="sans-serif">PW</text>
  </svg>
);

export const TsConfigIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <text x="5.5" y="11.5" textAnchor="middle" fill="#FBC02D" fontSize="10" fontWeight="bold" fontFamily="monospace">{"{}"}</text>
    <rect x="9.5" y="8" width="5.5" height="5.5" rx="1" fill="#3178C6" />
    <text x="12.2" y="12.5" textAnchor="middle" fill="white" fontSize="4.5" fontWeight="bold" fontFamily="sans-serif">TS</text>
  </svg>
);

export const SqlIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <ellipse cx="8" cy="3.5" rx="5.5" ry="2" fill="#E38C00"/>
    <path d="M2.5 3.5v4.5c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V3.5" fill="none" stroke="#E38C00" strokeWidth="1.2"/>
    <path d="M2.5 8v4.5c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V8" fill="none" stroke="#E38C00" strokeWidth="1.2"/>
  </svg>
);

export const ShellIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect width="16" height="16" rx="2.5" fill="#2A303C"/>
    <path d="M4 5.5L7 8L4 10.5M8.5 10.5H12" stroke="#4EAA25" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
);

export const YamlIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect width="16" height="16" rx="2.5" fill="#CB171E"/>
    <text x="8" y="11" textAnchor="middle" fill="white" fontSize="6.5" fontWeight="bold" fontFamily="sans-serif">YML</text>
  </svg>
);

export const MavenIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <text x="8" y="12" textAnchor="middle" fill="#4B8BF4" fontSize="13" fontWeight="bold" fontStyle="italic" fontFamily="serif">m</text>
  </svg>
);

export const DockerIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M14.5 7.5C14.3 7.5 13.9 7.6 13.6 7.8C13.2 6.8 12.3 6 11.2 6C11 6 10.9 6 10.7 6.1C10.3 5.4 9.6 5 8.7 5H8.6C8.2 4.4 7.6 4 6.9 4H5.8V6.5H4.2V7.8H1.5C1.5 11 3.8 13.5 7.5 13.5C11.5 13.5 14.5 10.8 14.5 7.5Z" fill="#2496ED"/>
    <rect x="3" y="6.5" width="1.2" height="1.2" fill="white"/>
    <rect x="4.6" y="6.5" width="1.2" height="1.2" fill="white"/>
    <rect x="6.2" y="6.5" width="1.2" height="1.2" fill="white"/>
  </svg>
);

export const GitIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M14.7 6.9L9.1 1.3C8.7 0.9 8.1 0.9 7.7 1.3L6.3 2.7L8.1 4.5C8.6 4.3 9.1 4.5 9.4 4.8C9.8 5.2 9.9 5.7 9.8 6.2L11.5 7.9C12 7.8 12.5 7.9 12.9 8.3C13.4 8.8 13.4 9.6 12.9 10.1C12.4 10.6 11.6 10.6 11.1 10.1C10.8 9.8 10.6 9.3 10.7 8.9L9.2 7.4V11.2C9.5 11.4 9.7 11.8 9.7 12.2C9.7 12.9 9.1 13.5 8.4 13.5C7.7 13.5 7.1 12.9 7.1 12.2C7.1 11.7 7.4 11.3 7.8 11.1V7.2C7.4 7 7.1 6.6 7.1 6.1C7.1 5.7 7.3 5.3 7.6 5L5.8 3.2L1.3 7.7C0.9 8.1 0.9 8.7 1.3 9.1L6.9 14.7C7.3 15.1 7.9 15.1 8.3 14.7L14.7 8.3C15.1 7.9 15.1 7.3 14.7 6.9Z" fill="#F05032"/>
  </svg>
);

export const MarkdownIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="1" y="2.5" width="14" height="11" rx="1.5" stroke="#4B8BF4" strokeWidth="1.2"/>
    <path d="M3.5 10.5V5.5L5.5 8L7.5 5.5V10.5M10.5 8V10.5M10.5 10.5L9 9M10.5 10.5L12 9" stroke="#4B8BF4" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
);

export const JsonIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <text x="8" y="11.5" textAnchor="middle" fill="#E5A638" fontSize="11" fontWeight="bold" fontFamily="monospace">{"{}"}</text>
  </svg>
);

export const EnvIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="2" y="2" width="12" height="12" rx="2" fill="#4E5157"/>
    <text x="8" y="11" textAnchor="middle" fill="#FFE052" fontSize="9" fontWeight="bold" fontFamily="monospace">=</text>
  </svg>
);

/** Authentic text document icon with horizontal text lines. */
export const TextFileIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M3 2C3 1.45 3.45 1 4 1H10L14 5V14C14 14.55 13.55 15 13 15H4C3.45 15 3 14.55 3 14V2Z" fill="#50545A" />
    <path d="M10 1V5H14" fill="#757980" />
    <rect x="5" y="7" width="6" height="1.2" rx="0.6" fill="#C4C6CB" />
    <rect x="5" y="9.5" width="6" height="1.2" rx="0.6" fill="#C4C6CB" />
    <rect x="5" y="12" width="3.8" height="1.2" rx="0.6" fill="#C4C6CB" />
  </svg>
);

/** Authentic properties / configuration file icon with settings sliders. */
export const PropertiesFileIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M3 2C3 1.45 3.45 1 4 1H10L14 5V14C14 14.55 13.55 15 13 15H4C3.45 15 3 14.55 3 14V2Z" fill="#3D5A80" />
    <path d="M10 1V5H14" fill="#5F82B0" />
    <line x1="5" y1="7" x2="11.5" y2="7" stroke="#BACCDD" strokeWidth="1.2" strokeLinecap="round" />
    <circle cx="7" cy="7" r="1.3" fill="#FFE052" />
    <line x1="5" y1="9.8" x2="11.5" y2="9.8" stroke="#BACCDD" strokeWidth="1.2" strokeLinecap="round" />
    <circle cx="9.8" cy="9.8" r="1.3" fill="#FFE052" />
    <line x1="5" y1="12.6" x2="11.5" y2="12.6" stroke="#BACCDD" strokeWidth="1.2" strokeLinecap="round" />
    <circle cx="6.5" cy="12.6" r="1.3" fill="#FFE052" />
  </svg>
);

/** Authentic HTML5 shield icon with crisp angle brackets symbol. */
export const HtmlFileIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M2.5 1.5L3.6 13.8L8 15L12.4 13.8L13.5 1.5H2.5Z" fill="#E44D26" />
    <path d="M8 2.6V13.9L11.5 12.9L12.4 2.6H8Z" fill="#F16529" />
    <path d="M5.8 5.5L4.2 7.8L5.8 10.1M10.2 5.5L11.8 7.8L10.2 10.1M8.8 5L7.2 10.5" stroke="white" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const FolderShape: React.FC<{ className?: string; fill: string; open?: boolean; mark?: React.ReactNode }> = ({ className = 'w-4 h-4', fill, open, mark }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    {open ? (
      <>
        <path d="M1.5 4a1 1 0 0 1 1-1h3.1l1.2 1.4h6.7a1 1 0 0 1 1 1V6.5H1.5V4Z" fill={fill} opacity=".65" />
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
  <FolderShape className={className} open={open} fill="#5B8DEF" mark={
    <>
      <circle cx="5.6" cy="10.2" r="1" fill="#fff" opacity=".95" />
      <circle cx="8.2" cy="10.2" r="1" fill="#fff" opacity=".95" />
      <circle cx="10.8" cy="10.2" r="1" fill="#fff" opacity=".95" />
    </>
  } />
);

/** src/main/java (blue) and src/test/java (green). */
export const SourceRootIcon: React.FC<{ className?: string; test?: boolean; open?: boolean }> = ({ className, test, open }) => (
  <FolderShape className={className} open={open} fill={test ? '#59A869' : '#4E8FEF'} mark={
    <rect x="9.4" y="8" width="3.6" height="3.6" rx=".7" fill="#fff" opacity=".92" />
  } />
);

/** src/main/resources and src/test/resources (amber/gold). */
export const ResourceRootIcon: React.FC<{ className?: string; test?: boolean; open?: boolean }> = ({ className, test, open }) => (
  <FolderShape className={className} open={open} fill={test ? '#C5963E' : '#D69E3D'} mark={
    <rect x="9.4" y="8" width="3.6" height="3.6" rx=".7" fill="#fff" opacity=".92" />
  } />
);

export const DefaultFileIcon: React.FC<{ className?: string }> = ({ className = "w-4 h-4" }) => (
  <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M3 2C3 1.4 3.4 1 4 1H10L14 5V14C14 14.6 13.6 15 13 15H4C3.4 15 3 14.6 3 14V2Z" fill="#4E5157"/>
    <path d="M10 1V5H14" fill="#6F737A"/>
  </svg>
);

const BadgeIcon: React.FC<{ text: string; color: string; className?: string }> = ({ text, color, className = 'w-4 h-4' }) => (
  <svg className={className} viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg">
    <rect width="16" height="16" rx="2" fill={color} />
    <text x="8" y="11.5" textAnchor="middle" fill="#fff" fontSize={text.length > 2 ? 6.5 : 8.5} fontWeight="bold" fontFamily="sans-serif">{text}</text>
  </svg>
);

const BADGES: Record<string, [string, string]> = {
  vue: ['V', '#42B883'], svelte: ['SV', '#FF3E00'],
  css: ['CS', '#1572B6'], scss: ['SC', '#CD6799'], sass: ['SA', '#CD6799'], less: ['LE', '#1D365D'],
  yml: ['YML', '#CB171E'], yaml: ['YML', '#CB171E'], toml: ['TML', '#9C4221'],
  sql: ['SQL', '#E38C00'], sh: ['SH', '#4EAA25'], bash: ['SH', '#4EAA25'], zsh: ['SH', '#4EAA25'], ps1: ['PS', '#012456'], bat: ['BAT', '#4E5157'], cmd: ['CMD', '#4E5157'],
  kt: ['KT', '#7F52FF'], kts: ['KT', '#7F52FF'], php: ['PHP', '#777BB4'], rb: ['RB', '#CC342D'], swift: ['SW', '#F05138'],
  dart: ['DT', '#0175C2'], lua: ['LU', '#000080'], scala: ['SC', '#DC322F'], gradle: ['GR', '#02303A'],
  svg: ['SVG', '#FFB13B'], png: ['IMG', '#26A69A'], jpg: ['IMG', '#26A69A'], jpeg: ['IMG', '#26A69A'], gif: ['IMG', '#26A69A'], webp: ['IMG', '#26A69A'], ico: ['IMG', '#26A69A'],
  lock: ['LCK', '#6F737A'], graphql: ['GQL', '#E10098'], proto: ['PB', '#4285F4'], prisma: ['PR', '#5A67D8'],
};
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
    // outer box fixes the 16px reference, so a theme's "150%" is relative to the icon, not to the surrounding text
    return (
      <span aria-hidden className="w-4 h-4 shrink-0 inline-flex items-center justify-center overflow-hidden leading-none select-none" style={{ fontSize: 16 }}>
        <span style={{ fontFamily: `"${g.fontId}", monospace`, color: g.fontColor, fontSize: g.fontSize, lineHeight: 1 }}>{g.fontCharacter}</span>
      </span>
    );
  }
  return <>{getBuiltinFileIcon(name, isDir, open, javaKind, fullPath)}</>;   // no theme / unresolved / broken image: built-in JetBrains icon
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

  // 1. Exact & pattern config file matches (matches Screenshot 1)
  if (lower === 'package.json' || lower === 'package-lock.json') return <NpmIcon />;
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
      return <DefaultFileIcon />;
    case 'md':
    case 'markdown':
      return <MarkdownIcon />;
    case 'json':
    case 'jsonc':
      return <JsonIcon />;
    case 'sql':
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
      return <TextFileIcon />;
    case 'properties':
    case 'conf':
    case 'config':
    case 'cfg':
    case 'ini':
      return <PropertiesFileIcon />;
    default:
      if (BADGES[ext]) return <BadgeIcon text={BADGES[ext][0]} color={BADGES[ext][1]} />;
      return <DefaultFileIcon />;
  }
}
