# BrowserSync

Extensão Manifest V3 que sincroniza em tempo real o histórico de navegação entre navegadores Chromium (por exemplo, Chrome e Brave), usando o Supabase como backend (REST + Realtime). Depois de configurada, não precisa de servidor local, PowerShell ou Python rodando.

```text
Chrome + extensão ─┐
                   ├── Supabase REST + Realtime ── tabela history_events
Brave + extensão ──┘
```

## Funcionalidades

- Captura cada novo acesso e envia para a tabela `history_events`.
- Recebe pelo Realtime os acessos feitos no outro navegador e os grava no histórico local.
- Prevenção de loop (um acesso recebido não é reenviado).
- Painel de status no ícone da extensão: conexão, último envio/recebimento e botão **Sincronizar agora** para buscar o que ficou pendente.
- Script para gerar um pacote por navegador, cada um com seu `deviceId`.

## Stack

JavaScript (service worker MV3), Supabase (Postgres, REST, Realtime), PowerShell para empacotamento. A pasta `backend/` guarda uma implementação anterior em Python (FastAPI), mantida só como referência.

## Configuração

### 1. Supabase

1. Crie um projeto no Supabase.
2. No **SQL Editor**, execute [supabase/schema.sql](supabase/schema.sql) (tabela, índices, políticas e Realtime).
3. Confirme que a tabela `public.history_events` existe e que o Realtime está habilitado para ela.

> O schema usa uma chave **publishable** e políticas abertas, pensado para uso pessoal. Nunca coloque uma chave `secret` na extensão. Para uso por várias pessoas, adicione autenticação e políticas RLS por usuário.

### 2. Extensão

```bash
cp extension/config.example.js extension/config.js
```

Preencha `supabaseUrl` e `supabasePublishableKey` em `extension/config.js`. Esse arquivo fica fora do git.

### 3. Gerar os pacotes

```powershell
.\scripts\package-extensions.ps1
# ou com identificadores próprios:
.\scripts\package-extensions.ps1 -ChromeDeviceId "Chrome-Notebook" -BraveDeviceId "Brave-Notebook"
```

Os pacotes são gerados em `dist/`.

### 4. Instalar

1. Extraia o pacote do navegador para uma pasta.
2. Abra `chrome://extensions` (ou `brave://extensions`) e ative o **Modo do desenvolvedor**.
3. Clique em **Carregar sem compactação** e escolha a pasta que contém o `manifest.json`.

Repita no outro navegador com o outro pacote (cada um precisa de um `deviceId` diferente).

## Testar

1. Abra uma página nova no Chrome e aguarde alguns segundos.
2. Abra `brave://history`: o endereço deve aparecer.
3. Faça o teste inverso.

Só acessos feitos depois da instalação são sincronizados; o histórico antigo não é copiado.

## Problemas comuns

- **Nada sincroniza:** no cartão da extensão, clique em **Service worker** e veja o console.
- **A extensão não carrega:** selecione a pasta extraída, não o ZIP.
- **O Realtime não conecta:** confira se o Realtime está ativo para `history_events`.

## Estrutura

```text
browsersync/
├── backend/                   # implementação local anterior (referência)
├── extension/
│   ├── background.js          # captura, REST, Realtime e prevenção de loop
│   ├── config.example.js      # modelo do config.js (URL e chave publishable)
│   ├── manifest.json
│   └── popup.html / .js / .css
├── scripts/package-extensions.ps1
└── supabase/schema.sql
```
