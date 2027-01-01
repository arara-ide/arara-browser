# Arara Browser 0.4.15

No Arara App pareado, abra as abas do computador pelo celular. Toque na página, role, preencha campos e navegue pelo histórico. A extensão mantém as abas pessoais protegidas contra fechamento e interrompe a captura se outra aba entrar em foco.

# Arara Browser 0.4.14

Por padrão, as abas ficam na janela atual. Em Configurações → Arara Suíte → Arara Browser → Abas e janelas, ative **Usar uma janela separada** para manter o comportamento anterior.

Ações que precisam de foco se alternam na mesma janela. Outras janelas continuam disponíveis. Na janela atual, a extensão volta à aba anterior ao fim da tarefa se você não tiver trocado de aba.

# Arara Browser 0.4.13

Após 15 segundos de inatividade do agente, a aba volta à posição anterior na janela de origem, preservando a aba selecionada e o foco. Se a janela de origem foi fechada, a aba fica aberta na janela de trabalho.

# Arara Browser 0.4.12

A extensão informa ao Arara Code uma sessão de conexão. Se o navegador perder o estado das ações em andamento, o Arara Code não reenvia cliques ou preenchimentos já despachados e avisa que a ação pode ter ocorrido. Ações interrompidas voltam marcadas como incertas. Em lotes, uma ação seguida de espera explícita dispensa a espera de estabilidade da página, porque a espera seguinte confirma o efeito.

# Arara Browser 0.4.11

Cliques e preenchimentos aguardam o alvo ficar disponível. Se a página trocar um controle, a extensão consulta novamente o seletor antes de agir. Um identificador removido interrompe a sequência.

# Arara Browser 0.4.10

O preenchimento de um campo já focado dispensa a espera de 500 ms. O cursor acompanha a rolagem desde o início. Entre cliques, a extensão observa a página antes de localizar o próximo alvo.

# Arara Browser 0.4.9

As ações respondem mais rápido. Depois de clicar, digitar ou rolar, a extensão espera a página parar de mudar (até 300 ms) em vez de aguardar sempre 300 ms. A digitação ficou duas vezes mais rápida e o intervalo entre cliques em lote caiu de 120 para 60 ms.

# Arara Browser 0.4.8

O botão de atualização abre o Arara Code em Configurações › Arara Browser, com o botão Atualizar em foco, em vez de baixar o pacote de novo. O popup mostra a atualização pendente assim que abre, usando a última verificação salva.

# Arara Browser 0.4.7

No Firefox, as conversas usam abas próprias em uma janela de trabalho compartilhada por modo de privacidade. Cliques em links aguardam a navegação. A espera por seletor aceita controles visíveis e habilitados.

# Arara Browser 0.4.6

A navegação aguarda a nova página antes de liberar a próxima ação do lote no Firefox. Se a espera expirar, o lote para.

# Arara Browser 0.4.5

O aviso diz “Arara está controlando esta tela.” e tem mais espaço à direita.

# Arara Browser 0.4.4

O aviso tem canto superior direito arredondado, mais espaço acima do texto e fundo preto com 80% de opacidade.

# Arara Browser 0.4.3

O aviso usa fundo preto com 70% de opacidade e padding simétrico. A logo volta a mostrar o bico inteiro.

# Arara Browser 0.4.2

O aviso de controle entra e sai com uma animação curta. O fundo preto translúcido se dissolve acima e ao lado do aviso, com bordas retas e texto sem sombra. Com o Arara Code atualizado, clique no aviso ou use o teclado para voltar à conversa ativa que iniciou o controle.

# Arara Browser 0.4.1

Move a própria aba para uma janela de trabalho em segundo plano, preservando a página carregada e os rascunhos. Se a transferência falhar ou fechar a janela de origem, a IA continua na aba atual.

A aba controlada mostra a logo à esquerda do aviso, sobre um degradê curto e arredondado no canto inferior esquerdo. O cursor repousa no canto inferior direito entre os movimentos. Preenchimento e rolagem continuam quando a janela fica oculta.

# Arara Browser 0.4.0

Conecta sozinho ao Arara Code, sem código: a extensão procura o Arara Code neste computador e confirma que é ele antes de conectar. Se uma janela fechar, a conexão passa para outra janela aberta.

Todas as janelas do Arara Code usam o mesmo navegador, e vários navegadores (Chrome, Edge, Brave e Firefox) podem ficar conectados ao mesmo tempo. Cada conversa usa a própria aba, então várias conversas trabalham em paralelo.

O popup mostra o status com a logo do Arara e um texto curto. A integração dedicada ao ChatGPT foi removida. **Atenção:** conecta apenas ao Arara Code atualizado.

# Arara Browser 0.3.4

Mostra a versão instalada e o status de atualização em uma linha. Desativa a integração dedicada ao ChatGPT.

# Arara Browser 0.3.3

Corrige a largura do popup no Chrome quando a janela é estreita.

# Arara Browser 0.3.2

Melhora os avisos de conexão, acesso aos sites e atualização, com um popup que se adapta a janelas estreitas e ao tema do navegador.

Adiciona pareamento pelo teclado e avisos de atividade para leitores de tela. O cursor respeita a preferência por movimento reduzido.

# Arara Browser 0.3.1

Simplifica o popup de conexão e reúne as atualizações em um único aviso.

# Arara Browser 0.2.9

Adiciona a ação `export_session` para exportar cookies e `localStorage` de um site do navegador do usuário para o navegador embutido do Arara Code.

Adiciona a permissão `cookies` no manifesto. Versão sincronizada no pacote, manifesto e lockfile. Nenhuma nova dependência de runtime.

# Arara Browser 0.2.8

Oculta os valores dos campos de senha nos resultados de ações e nas leituras estruturadas de páginas.

# Arara Browser 0.2.7

Corrige mensagens de erro exibidas ao usuário ao conectar com código inválido ou quando a IDE está inacessível, evitando textos crus de exceções do navegador, e traduz a chave `documentBusy` no catálogo `pt_BR`.

Versão sincronizada no pacote, manifesto e lockfile. Nenhuma nova permissão ou dependência de runtime.

# Arara Browser 0.2.6

Corrige a perda de respostas no Firefox quando o background é suspenso durante uma ação. A execução permanece vinculada ao evento da extensão até terminar, mantendo o polling de presença independente e o fluxo existente no Chrome, Edge e Brave.

Inclui o cache compartilhado de atualizações: verificações válidas duram 12 horas e falhas aguardam 10 minutos antes de uma nova tentativa. Popup e background usam o mesmo resultado.

Versão sincronizada no pacote, manifesto e lockfile. Nenhuma nova permissão ou dependência de runtime.

Extensão do Arara para conectar o seu navegador ao Arara Code: o ChatGPT do navegador vira uma plataforma do chat, e a IA da IDE pode trabalhar nas suas abas quando você menciona **Meu navegador** no chat lateral ou no Arara Bot.

Novidades: o popup ficou mais direto, com um botão só para conectar e desconectar. A IA digita a 2.000 caracteres por minuto e o cursor dela ficou menor. Todo clique da IA passa pelo cursor, inclusive os feitos por script, e ela pode clicar em vários elementos em sequência. Ao ler um elemento fora da tela, a página rola com o cursor acompanhando. A extensão funciona no Chrome, Edge, Brave e Firefox 128 ou superior, com a IA listando, abrindo e fechando abas, navegando, lendo, clicando, preenchendo, rolando, rodando scripts, vendo o console e a rede e tirando print. Versões velhas pedem atualização antes de trabalhar.

Baixe o ZIP abaixo e extraia em uma pasta permanente. No Chrome, Edge ou Brave (121 ou superior), abra Extensões → Modo do desenvolvedor → Carregar sem compactação e selecione essa pasta. No Firefox (versão de teste), baixe `arara-browser-<versão>.xpi`, abra `about:debugging#/runtime/this-firefox`, clique em Carregar extensão temporária… e escolha o arquivo. O Firefox remove a extensão ao fechar.

Para atualizar, extraia o novo ZIP na mesma pasta e clique em Recarregar na tela de extensões. Atualize também a aba do ChatGPT. A IDE pode baixar, verificar e substituir os arquivos pelo botão Atualizar extensão na tela de conexão.

O arquivo SHA256SUMS permite conferir a integridade do ZIP. Não use os arquivos automáticos “Source code” para instalar.
