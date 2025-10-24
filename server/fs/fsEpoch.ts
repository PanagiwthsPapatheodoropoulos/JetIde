let structure = 0;   // files created / deleted / renamed, git operations
let content = 0;     // any content change
export const bumpStructure = (): void => { structure++; content++; };
export const bumpContent = (): void => { content++; };
export const structureEpoch = (): number => structure;
export const contentEpoch = (): number => content;
