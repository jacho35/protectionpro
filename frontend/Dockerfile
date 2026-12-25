FROM nginx:alpine

# Remove default nginx config
RUN rm /etc/nginx/conf.d/default.conf

# Copy custom nginx config
COPY nginx.conf /etc/nginx/conf.d/default.conf
# Writes /etc/nginx/real-ip.conf from PP_TRUSTED_PROXIES at start-up (see nginx.conf)
COPY real-ip.sh /docker-entrypoint.d/40-real-ip.sh

# Copy frontend files
COPY index.html /usr/share/nginx/html/
COPY verification.html /usr/share/nginx/html/
COPY css/ /usr/share/nginx/html/css/
COPY js/ /usr/share/nginx/html/js/
COPY img/ /usr/share/nginx/html/img/
COPY samples/ /usr/share/nginx/html/samples/

# Content hash in every js / css link, and a compressed copy of each text file (see nginx.conf)
COPY stamp-assets.sh /tmp/stamp-assets.sh
RUN sh /tmp/stamp-assets.sh /usr/share/nginx/html && rm /tmp/stamp-assets.sh

EXPOSE 80
