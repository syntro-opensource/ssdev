# Silverstripe development image

These files are migrated from the `container/silverstripe-dev` directory in
[`syntro-opensource/workflows`](https://github.com/syntro-opensource/workflows/tree/master/container/silverstripe-dev),
at commit `d4f6b06a7e2ada42eef232819cafd702ef11833e`. The Dockerfile and
`srv_conf` configuration are preserved without redesigning the image. The
upstream commit adds `USER www-data`; ssdev deliberately retains `USER root` to
match the published image and its existing Composer/provisioning permissions.
Apache workers remain `www-data`. This compatibility exception is the only
intentional Dockerfile difference.

The upstream image directory did not contain a separate copyright or license
notice when migrated. Refer to the upstream repository and the ssdev
[`LICENSE`](../../LICENSE) for licensing information. PHP, Composer, Apache,
and the PHP extension installer remain subject to their respective upstream
licenses.

The image builds independently with, for example:

```sh
docker build --build-arg PHP_VERSION=8.4 \
  -t syntrocontainer/silverstripe-dev:local-8.4-apache \
  docker/silverstripe-dev
```
