# Образ стенда характеризации SET (issue #5889): только среда исполнения — Apache + mod_php + mysqli.
# Код ядра в образ не входит: stand.sh кладёт его в контейнер при каждом запуске, поэтому образ
# собирается один раз и не пересобирается при правке index.php.
FROM php:8.2-apache

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl libonig-dev libzip-dev \
    && docker-php-ext-install mysqli mbstring zip \
    && a2enmod rewrite headers \
    && cp "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini" \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /var/www/html
