# Use the official Ubuntu 22.04 LTS base image
FROM ubuntu:22.04

# Install nginx and remove the default site in the SAME layer.
# NOTE: deleting a file in a later RUN only adds a "whiteout" to the image. Some container
# runtimes (seen on the MSC dev server: containerd overlay) don't apply those whiteouts, so
# files deleted in a later layer come back at run time. Never rely on cross-layer deletes here.
# Old lines (rollback):
# RUN apt-get update && \
#   apt-get install -y nginx
# RUN rm /etc/nginx/sites-enabled/default
RUN apt-get update && \
  apt-get install -y nginx && \
  rm -f /etc/nginx/sites-enabled/default

# NOTE: nginx/project.conf.template is a full nginx.conf ("user" directive), it must never be
# in sites-enabled. It used to be copied here and deleted later, which brought it back on the
# MSC dev server (see above) and broke nginx: "user" directive is not allowed here.
# Old line (rollback):
# COPY ./nginx/project.conf.template /etc/nginx/sites-enabled/

RUN apt-get update && apt-get install -y -q --no-install-recommends \
  apt-transport-https \
  build-essential \
  ca-certificates \
  curl \
  git \
  libssl-dev \
  wget \
  && rm -rf /var/lib/apt/lists/*
RUN apt-get update
RUN apt-get install -y vim nano

RUN apt-get update \
  && apt-get install -y gnupg \
  && wget -q -O - https://dl-ssl.google.com/linux/linux_signing_key.pub | apt-key add - \
  && sh -c 'echo "deb [arch=amd64] http://dl.google.com/linux/chrome/deb/ stable main" >> /etc/apt/sources.list.d/google.list' \
  && apt-get update \
  && apt-get install -y google-chrome-stable fonts-ipafont-gothic fonts-wqy-zenhei fonts-thai-tlwg fonts-kacst fonts-freefont-ttf libxss1 \
  --no-install-recommends \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /root

# c9sdk fork with sub path (C9_SUB_PATH) + new Node.js support
ARG C9SDK_REPO=https://github.com/lequanghuylc/c9sdk.git
ARG C9SDK_BRANCH=feature/sub-path-node22
RUN git clone --branch "$C9SDK_BRANCH" "$C9SDK_REPO" c9sdk

WORKDIR /root/c9sdk

# Python 3 from Ubuntu (3.10): `python3` and `python` (python-is-python3), with pip and venv.
# NOTE: Python 2.7 was only built here for the official c9 installer (pty.js build, tmux version
# check written in Python 2). That installer is no longer used (see "Cloud9 dependencies" below).
# Old lines (rollback):
# ARG PYTHON_VERSION=2.7.5
# RUN apt-get update \
#   && apt-get install -y wget gcc make openssl libffi-dev libgdbm-dev libsqlite3-dev libssl-dev zlib1g-dev \
#   && apt-get clean
# WORKDIR /tmp/
# # Build Python from source
# RUN wget https://www.python.org/ftp/python/$PYTHON_VERSION/Python-$PYTHON_VERSION.tgz \
#   && tar --extract -f Python-$PYTHON_VERSION.tgz \
#   && cd ./Python-$PYTHON_VERSION/ \
#   && ./configure --enable-optimizations --prefix=/usr/local \
#   && make && make install \
#   && cd ../ \
#   && rm -r ./Python-$PYTHON_VERSION*
RUN apt-get update \
  && apt-get install -y wget gcc make openssl libffi-dev libgdbm-dev libsqlite3-dev libssl-dev zlib1g-dev \
     python3 python3-pip python3-venv python-is-python3 \
  && apt-get clean

RUN python --version && python3 --version

WORKDIR /root/c9sdk

RUN apt install -y lld libevent-dev libbsd-dev

RUN apt install -y locales-all

ARG DEBIAN_FRONTEND=noninteractive
RUN rm /bin/sh && ln -s /bin/bash /bin/sh
ENV NVM_DIR /usr/local/nvm
# Node.js used by the IDE server, its file/terminal worker and as default node in the container
ARG NODE_VERSION=24

RUN mkdir -p "$NVM_DIR"; \
    curl -o- \
        "https://raw.githubusercontent.com/nvm-sh/nvm/master/install.sh" | \
        bash \
    ; \
    source $NVM_DIR/nvm.sh; \
    nvm install $NODE_VERSION && nvm alias default $NODE_VERSION && ln -s "$NVM_DIR/versions/node/$(nvm version)/bin/node" "/usr/local/bin/node" && ln -s "$NVM_DIR/versions/node/$(nvm version)/bin/npm" "/usr/local/bin/npm" && ln -s "$NVM_DIR/versions/node/$(nvm version)/bin/npx" "/usr/local/bin/npx" && ln -s "$NVM_DIR/versions/node/$(nvm version)/bin/pm2" "/usr/local/bin/pm2" && ln -s "$NVM_DIR/versions/node/$(nvm version)/bin/yarn" "/usr/local/bin/yarn"

RUN npm i -g pm2 yarn

# Cloud9 dependencies in ~/.c9, without the official c9 installer (it requires Python 2.7,
# downloads node v6 and compiles tmux 2.2):
#   ~/.c9/node      -> the Node.js above
#   ~/.c9/bin/tmux  -> tmux from Ubuntu
#   nak (search)    -> npm, same tarball the installer used
#   ~/.c9/installed -> tells the IDE and install-sdk.sh that the dependencies are installed
# ("collab" is disabled in standalone mode, pty is built below)
# Old lines (rollback):
# RUN source $NVM_DIR/nvm.sh \
#   && mkdir -p /root/.c9 \
#   && ln -s "$NVM_DIR/versions/node/$(nvm version)" /root/.c9/node \
#   && curl -fsSL https://raw.githubusercontent.com/c9/install/master/install.sh | bash -s install tmux nak
RUN source $NVM_DIR/nvm.sh \
  && apt-get update && apt-get install -y tmux \
  && mkdir -p /root/.c9/bin /root/.c9/node_modules \
  && ln -s "$NVM_DIR/versions/node/$(nvm version)" /root/.c9/node \
  && ln -s "$(command -v tmux)" /root/.c9/bin/tmux \
  && cd /root/.c9 && npm install --no-audit --no-fund --no-save https://github.com/c9/nak/tarball/c9 \
  && echo 1 > /root/.c9/installed \
  && /root/.c9/bin/tmux -V && test -x /root/.c9/node_modules/.bin/nak

# Terminal support: node-pty built for the Node.js above (node-gyp needs python3)
ARG NODE_PTY_VERSION=1.1.0
RUN apt-get update && apt-get install -y python3 \
  && mkdir -p /tmp/node-pty && cd /tmp/node-pty \
  && npm init -y > /dev/null \
  && npm install --no-audit --no-fund node-pty@$NODE_PTY_VERSION \
  && cp -r node_modules/node-pty node_modules/node-addon-api /root/.c9/node_modules/ \
  && cd / && rm -rf /tmp/node-pty \
  && /root/.c9/node/bin/node -e "require('/root/.c9/node_modules/node-pty'); console.log('node-pty OK on', process.version)"

# install the IDE's node modules (global deps are already in ~/.c9)
# NO_PULL: keep the cloned fork as is (don't merge upstream c9/core)
RUN NO_PULL=1 scripts/install-sdk.sh

COPY ./nginx/c9-ide.conf /etc/nginx/snippets/c9-ide.conf
# IDE auth modes (C9_AUTH), chosen at start by c9-auth-mode.sh
COPY ./nginx/c9-ide.conf /etc/nginx/snippets/c9-ide.d/basic.conf
COPY ./nginx/c9-ide.firebase.conf /etc/nginx/snippets/c9-ide.d/firebase.conf
COPY ./auth /root/c9-auth
COPY ./nginx/project.conf /etc/nginx/sites-enabled/

# Old line (rollback, see the NOTE at the top: the template is no longer copied):
# RUN rm /etc/nginx/sites-enabled/project.conf.template

ARG C9SDK_PASSWORD=password

# The IDE is served at http://<domain>/ide/ (see nginx/c9-ide.conf), the root path is
# left for the main application (static welcome page while nothing listens on port 3000)
ENV C9_SUB_PATH=/ide

COPY .bashrc /tmp/.bashrc
# NOTE: the appended file must end with a newline. Installers (Claude Code, Cursor agent...)
# tell users to run `echo 'export PATH=...' >> ~/.bashrc`; without the trailing newline that
# line is glued to the last one ("fiexport PATH=...") and ~/.bashrc stops working.
# `sed '$a\'` adds the newline only when it's missing (also covers future edits of .bashrc).
# Old line (rollback):
# RUN cat /tmp/.bashrc >> /root/.bashrc
RUN sed '$a\' /tmp/.bashrc >> /root/.bashrc

RUN apt install cron sudo zip ruby-full -y
RUN gem install bundler

COPY .profile /tmp/.profile
# same as ~/.bashrc above: always end with a newline
# Old line (rollback):
# RUN cat /tmp/.profile >> /root/.profile
RUN sed '$a\' /tmp/.profile >> /root/.profile

# CMD pm2 start server.js --name="c9sdk" -- -w / -l 0.0.0.0 -p 3399 -a c9sdk:${C9SDK_PASSWORD} && nginx -c /etc/nginx/nginx.conf && pm2 log 0

# install envsubst & supervisor
RUN apt install -y supervisor gettext-base
# use envsubst to convert supervisord.conf.template to supervisord.conf
COPY supervisord.conf.template /etc/supervisor/conf.d/
RUN envsubst < /etc/supervisor/conf.d/supervisord.conf.template > /etc/supervisor/conf.d/supervisord.conf
COPY pm2-server-managers /root/pm2-server-managers
COPY nginx/welcome /var/www/welcome

RUN apt update && apt install rsync -y

WORKDIR /root
COPY initial_command.sh .
COPY prepare_supervisord.sh .
RUN chmod +x initial_command.sh prepare_supervisord.sh

WORKDIR /root/pm2-server-managers
RUN chmod a+x detect-git-repo-deployment.sh ensure-ide-route.sh c9-auth-mode.sh


# export all env to /env.sh file at build time
RUN touch /env.sh
RUN printenv | while IFS='=' read -r k v; do printf 'export %s="%s"\n' "$k" "$(printf '%s' "$v" | sed 's/"/\\"/g')"; done > /env.sh
RUN chmod +x /env.sh

# Re-run envsubst at start so runtime secrets (e.g. C9SDK_PASSWORD) land in supervisord.conf
CMD /root/prepare_supervisord.sh && printenv | while IFS='=' read -r k v; do printf 'export %s="%s"\n' "$k" "$(printf '%s' "$v" | sed 's/"/\\"/g')"; done > /env.sh && supervisord -c /etc/supervisor/conf.d/supervisord.conf
EXPOSE 8080