# Lampa Vault

**Lampa Vault** — плагин для загрузки фильмов и отдельных серий из Lampa на домашний NAS. Выберите раздачу с пульта, откройте «Скачанные» и продолжите просмотр с той же отметки на другом устройстве.

[**Открыть YAML для Portainer**](https://raw.githubusercontent.com/Alekshas/lampa-vault/main/deploy/compose.yml) · [Установка](#установка-через-portainer) · [Переменные и устройство стека](deploy/README.md) · [Помощь](#если-что-то-не-работает) · [История версий](CHANGELOG.md)

## Как это работает

[![В Lampa выбираем две серии «Орбиты» из трёх, следим за загрузкой и продолжаем просмотр с 00:14](.github/media/lampa-vault.gif)](https://raw.githubusercontent.com/Alekshas/lampa-vault/main/.github/media/lampa-vault.mp4)

[**Скачать полную запись с подсказками для пульта**](https://raw.githubusercontent.com/Alekshas/lampa-vault/main/.github/media/lampa-vault.mp4) · MP4 · 1:02 · 8,5 МБ

В ролике мы выбираем две серии «Орбиты» из трёх и следим за загрузкой в **«Скачанных»**. Запускаем первую серию с NAS и выходим из плеера на **00:14**. В другом профиле браузера, подключённом к тому же Vault, кнопка **«Продолжить»** возвращает нас к этой сцене.

<sub>Карточку сериала и результат поиска подготовили для съёмки. Загрузку через qBittorrent показали в ускоренном темпе. Для 3D-сцен адаптировали текстуры <a href="https://www.solarsystemscope.com/textures/">Solar System Scope</a> по лицензии <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.</sub>

## Установка через Portainer

**[Скачать ZIP для lampa.mx · 2.1.0-alpha.1](https://github.com/Alekshas/lampa-vault/releases/download/v2.1.0-alpha.1/lampa-vault-portainer-2.1.0-alpha.1.zip)** · [Страница предварительного выпуска](https://github.com/Alekshas/lampa-vault/releases/tag/v2.1.0-alpha.1)

В архиве откройте `START.txt`. Для установки через Web editor следуйте инструкции ниже. При обновлении с beta.24 достаточно [заменить образ](deploy/README.md#установка-через-docker-compose) в прежнем стеке.

Если вы смотрите через **lampa.mx**, а на NAS уже работает **qBittorrent 5.x** в Docker, добавьте один контейнер Vault. Адрес запуска Lampa остаётся прежним. Отдельно устанавливать Lampac, nginx или TorrServer не нужно.

Понадобятся Portainer с Docker Standalone, NAS на AMD64 или ARM64 и работающий поиск торрентов в Lampa. Образ скачивается без входа в GitHub. Если вам прислали ZIP, используйте [инструкцию из архива](deploy/portainer/START.txt).

### 1. Найдите сеть и папку qBittorrent

В Portainer откройте [**Containers → ваш qBittorrent**](https://docs.portainer.io/user/docker/containers/view).

- **Connected networks** — запишите имя сети Docker, например `arr_default`. Оно понадобится для `QBT_NETWORK`.
- **Volumes** — найдите папку NAS, которая подключена как `/data`. Если это `/volume1/data`, создайте на NAS папку `/volume1/data/torrents/lampa`. Это ваш `MEDIA_DIR`.

Внутри qBittorrent та же папка должна быть доступна для записи по пути **`/data/torrents/lampa`**. Для Vault разрешите чтение файлов и доступ к подкаталогам пользователю и группе `1000:1000`. [Что делать, если подключена только папка `/downloads`](deploy/README.md#папка-для-загрузок)

### 2. Создайте стек Vault

В Portainer выберите [**Stacks → Add stack → Web editor**](https://docs.portainer.io/user/docker/stacks/add). Назовите стек `lampa-vault` и вставьте [готовый YAML](https://raw.githubusercontent.com/Alekshas/lampa-vault/main/deploy/compose.yml) целиком.

В **Environment variables** задайте пять обязательных значений. Замените примеры своими.

| Имя | Пример | Что указать |
| --- | --- | --- |
| `NAS_IP` | `192.168.10.20` | Локальный IPv4 вашего NAS |
| `NAS_SUBNET` | `192.168.10.0/24` | Домашняя сеть с маской. В примере маска `255.255.255.0` |
| `MEDIA_DIR` | `/volume1/data/torrents/lampa` | Папка на NAS из шага 1 |
| `QBT_PASSWORD` | Введите в Portainer | Пароль веб-интерфейса qBittorrent без дополнительных кавычек и префикса `raw:` |
| `LAMPA_URL` | `http://lampa.mx` | Адрес страницы Lampa после перенаправлений. Сохраните `http://` или `https://` и порт, уберите путь и конечный `/` |

**Сверьте подключение к qBittorrent.** По умолчанию Vault использует сеть `proxy`, адрес `http://qbittorrent:8080` и логин `admin`. Если значения отличаются, укажите имя сети в `QBT_NETWORK`, внутренний адрес в `QBT_URL` и логин в `QBT_USER`. [Пример с разными портами на NAS и в Docker](deploy/README.md#адрес-qbittorrent)

> [!IMPORTANT]
> **Для скачивания из Lampa задайте `ALLOW_DOWNLOADS=true`.** По умолчанию доступны просмотр и сохранение позиции. В полном режиме скрипты страницы Lampa могут также удалять загрузки Vault вместе с файлами. Используйте только доверенную страницу и расширения. У Vault нет отдельных паролей для зрителей. Не открывайте порт в интернет.

Нажмите **Deploy the stack**.

### 3. Подключите расширение

В обоих адресах замените `192.168.10.20` на IP своего NAS. Если вы меняли `NAS_PORT`, подставьте свой порт вместо `9121`.

1. Откройте в браузере `http://192.168.10.20:9121/_nas/health`. Должны появиться `"ok": true` и `"data_mounted": true`.
2. В Lampa откройте **Настройки → Расширения → Добавить плагин** и введите ссылку.

   ```text
   http://192.168.10.20:9121/lampa-vault.js
   ```

3. Перезапустите Lampa и откройте **Скачанные**. Обновите страницу проверки в браузере. После первого обращения к qBittorrent вы увидите `"qbt_authenticated": true`.
4. На остальных устройствах добавьте ту же ссылку и перезапустите Lampa.

### 4. Скачайте первую серию

В результатах поиска торрентов удерживайте **ОК** на раздаче. Нажмите **Выбрать серии** для отдельных эпизодов или **Скачать на NAS** для всей раздачи. Ход загрузки и свободное место появятся в **Скачанных**.

При первом запуске пустой список — это нормально. Vault показывает только загрузки, которые вы добавили через плагин.

## Если что-то не работает

| Что видно | Что проверить |
| --- | --- |
| Стек сообщает `network not found` | Скопируйте точное имя сети qBittorrent в `QBT_NETWORK`. |
| На порту 9121 ошибка 404 | Введите полный путь `/_nas/health` или `/lampa-vault.js`. У корневого адреса нет страницы. |
| На `/_nas/health` ошибка 403 | Сверьте IP, порт и `NAS_SUBNET`. Если Docker подменяет IP клиента, см. [настройку шлюза](deploy/README.md#сеть-и-доступ). |
| Плагин не появился | Проверьте `LAMPA_URL`. Страница HTTPS может блокировать загрузку плагина по локальному HTTP. [Подробнее](deploy/portainer/HELP.txt) |
| После открытия «Скачанных» осталось `qbt_authenticated: false` | Сверьте сеть, внутренний адрес WebUI, логин и пароль. До открытия раздела `false` допустимо. |
| Нет кнопки «Скачать на NAS» | Укажите `ALLOW_DOWNLOADS=true`, обновите стек и перезапустите Lampa. |

[Подробнее о подключении, паролях и TorrServer](deploy/portainer/HELP.txt)

## Что ещё умеет Vault

- Значок диска в ленте показывает, что фильм или сериал уже есть на NAS.
- Если на всю очередь загрузок не хватит места, Vault подскажет, сколько освободить.
- В карточке сериала можно продолжить просмотр, увидеть новые выпуски и докачать пропущенные серии.
- С TorrServer можно начать просмотр до завершения загрузки и продолжить с сохранённой отметки.
- [Дополнительная синхронизация профиля](deploy/README.md#история-и-воспроизведение) переносит закладки, историю и таймкоды самой Lampa между устройствами.

## Обновление

В Portainer откройте [**Stacks → lampa-vault → Editor**](https://docs.portainer.io/user/docker/stacks/edit). Замените строку `image:` на актуальную из [шаблона](deploy/compose.yml), нажмите **Update the stack** и перезапустите Lampa.

Сохраните имена стека и сервиса, переменные, папку загрузок и том `history`, подключённый к `/state`. Повторно добавлять расширение не нужно. [Совместимость и установка через Docker Compose](deploy/README.md#установка-через-docker-compose)

<details>
<summary>Для разработчиков</summary>

Интерфейс и стили находятся в [client/](client/), API и работа с qBittorrent — в [server/](server/). [Сборщик](container/bundle.py) объединяет клиентские модули в один скрипт. [Запуск контейнера](container/start.py) и [конфигурация nginx](container/nginx.conf) находятся в `container/`.

Для разработки нужны Python 3, Node.js и Docker Compose. Выполняйте команды из корня проекта.

| Команда | Назначение |
| --- | --- |
| `python3 -B build.py` | Проверки исходников и конфигураций |
| `python3 -B build.py --local` | Те же проверки, сборка образа и проверка контейнеров в изолированной сети |
| `python3 -B build.py --prepare-release` | Подстановка [версии](VERSION) в шаблоны и сборка архива Portainer в `release/` |

При добавлении файлов сверяйтесь с [`.gitignore`](.gitignore), [`.dockerignore`](.dockerignore) и [build.py](build.py). Порядок выпуска описан в [AGENTS.md](AGENTS.md).

При отправке тега `vX.Y.Z`, `vX.Y.Z-alpha.N` или `vX.Y.Z-beta.N` [GitHub Actions](.github/workflows/image.yml) проверяет исходники и контейнеры, затем публикует `ghcr.io/alekshas/lampa-vault` для Linux AMD64 и ARM64. Тег образа совпадает с версией без префикса `v`. Обновление NAS выполняется вручную.

Если GitHub пропустил событие отправки тега, откройте **Actions → Lampa Vault image → Run workflow**, выберите `main` и укажите полный тег с префиксом `v`. Сборка берёт исходники из тега. Перед повторным запуском проверьте наличие версии в GHCR. Существующий образ защищён от перезаписи.

</details>
