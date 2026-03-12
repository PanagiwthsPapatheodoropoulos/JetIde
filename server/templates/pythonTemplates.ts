import { slug, type ProjectTemplate } from './types';

export const PYTHON_TEMPLATES: ProjectTemplate[] = [
  {
    id: 'python-cli',
    name: 'Python Application (Modern pyproject.toml)',
    language: 'python',
    category: 'Python',
    description: 'Modern Python application using standard packaging and type hints.',
    icon: 'python',
    entryFile: 'main.py',
    optionsSchema: [
      {
        id: 'pythonVersion',
        label: 'Python Target Version',
        type: 'select',
        default: '3.12',
        options: [
          { value: '3.12', label: 'Python 3.12 (Recommended)' },
          { value: '3.13', label: 'Python 3.13 (Latest)' },
          { value: '3.11', label: 'Python 3.11' },
          { value: '3.10', label: 'Python 3.10' },
        ],
      },
      {
        id: 'buildTool',
        label: 'Packaging Tool',
        type: 'select',
        default: 'uv',
        options: [
          { value: 'uv', label: 'uv (Ultra-fast modern pyproject.toml)' },
          { value: 'poetry', label: 'Poetry (pyproject.toml layout)' },
          { value: 'pip', label: 'pip / standard venv (requirements.txt)' },
        ],
      },
      {
        id: 'includeLinter',
        label: 'Configure Ruff & mypy linting / type-checking',
        type: 'checkbox',
        default: true,
      },
    ],
    files: (projectName, options = {}) => {
      const pyVer = options.pythonVersion || '3.12';
      const tool = options.buildTool || 'uv';
      const linter = options.includeLinter !== false;
      const pkg = slug(projectName);
      const files: Record<string, string> = {
        'main.py': `def main() -> None:
    print("Hello from ${projectName} (Python ${pyVer})!")

if __name__ == "__main__":
    main()
`,
        'README.md': `# ${projectName}

Python application created with JetIDE.

\`\`\`bash
${tool === 'uv' ? 'uv run main.py' : tool === 'poetry' ? 'poetry run python main.py' : 'python main.py'}
\`\`\`
`,
        '.gitignore': `__pycache__/
*.py[cod]
*$py.class
.venv/
env/
dist/
build/
.ruff_cache/
.mypy_cache/
`,
      };

      if (tool === 'pip') {
        files['requirements.txt'] = `# Dependencies for ${projectName}\n`;
        files['requirements-dev.txt'] = linter ? `ruff>=0.4.0\nmypy>=1.10.0\n` : '';
      } else if (tool === 'poetry') {
        files['pyproject.toml'] = `[tool.poetry]
name = "${pkg}"
version = "0.1.0"
description = "Created with JetIDE"
authors = ["Your Name <you@example.com>"]
readme = "README.md"
package-mode = false

[tool.poetry.dependencies]
python = "^${pyVer}"

${linter ? `[tool.poetry.group.dev.dependencies]
ruff = "^0.4.0"
mypy = "^1.10.0"
` : ''}
[build-system]
requires = ["poetry-core"]
build-backend = "poetry.core.masonry.api"
`;
      } else {
        files['pyproject.toml'] = `[project]
name = "${pkg}"
version = "0.1.0"
description = "Created with JetIDE"
readme = "README.md"
requires-python = ">=${pyVer}"
dependencies = []

${linter ? `[tool.ruff]
line-length = 100
target-version = "py${pyVer.replace('.', '')}"

[tool.mypy]
python_version = "${pyVer}"
strict = true
` : ''}`;
      }
      return files;
    },
  },
  {
    id: 'python-fastapi',
    name: 'FastAPI REST API',
    language: 'python',
    category: 'Python',
    description: 'High-performance async REST API with FastAPI, Pydantic, and Uvicorn server.',
    icon: 'python',
    entryFile: 'main.py',
    optionsSchema: [
      {
        id: 'pythonVersion',
        label: 'Python Version',
        type: 'select',
        default: '3.12',
        options: [
          { value: '3.12', label: 'Python 3.12 (Recommended)' },
          { value: '3.13', label: 'Python 3.13' },
          { value: '3.11', label: 'Python 3.11' },
        ],
      },
      {
        id: 'port',
        label: 'Server Port',
        type: 'text',
        default: '8000',
        pattern: '^\\d{1,5}$',
      },
      {
        id: 'includePydantic',
        label: 'Include Pydantic V2 schemas and health/items endpoints',
        type: 'checkbox',
        default: true,
      },
    ],
    files: (projectName, options = {}) => {
      const pyVer = options.pythonVersion || '3.12';
      const port = parseInt(options.port, 10) || 8000;
      const withPydantic = options.includePydantic !== false;
      const pkg = slug(projectName);
      return {
        'pyproject.toml': `[project]
name = "${pkg}"
version = "0.1.0"
description = "${projectName} FastAPI Service"
requires-python = ">=${pyVer}"
dependencies = [
    "fastapi>=0.110.0",
    "uvicorn>=0.29.0",
    "pydantic>=2.7.0",
]
`,
        'main.py': `from fastapi import FastAPI
${withPydantic ? 'from pydantic import BaseModel, Field\n' : ''}
app = FastAPI(title="${projectName} API", version="0.1.0")
${withPydantic ? `
class Item(BaseModel):
    id: int
    name: str = Field(..., examples=["Sample Item"])
    price: float = Field(..., ge=0)

items_db: dict[int, Item] = {
    1: Item(id=1, name="Widget", price=19.99),
}
` : ''}
@app.get("/")
def read_root():
    return {"message": "Welcome to ${projectName} API!", "status": "online", "python": "${pyVer}"}

@app.get("/health")
def health():
    return {"status": "ok"}
${withPydantic ? `
@app.get("/items/{item_id}", response_model=Item)
def read_item(item_id: int):
    return items_db.get(item_id, Item(id=item_id, name="Default", price=0.0))

@app.post("/items/", response_model=Item)
def create_item(item: Item):
    items_db[item.id] = item
    return item
` : ''}
if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=${port}, reload=True)
`,
        '.gitignore': `__pycache__/
.venv/
*.pyc
`,
      };
    },
  },
];
