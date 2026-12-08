# Testing

The Docker integration checks can be run with
`SSDEV_DOCKER_INTEGRATION=1 npm test -- --runInBand`. They require a running
Docker daemon and the default host and MySQL images; they create temporary
containers and volumes.