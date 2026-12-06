"""Verify frontend isolation using running Docker endpoints, without changing services."""
import argparse
from datetime import datetime, timezone
import ipaddress
import json
from pathlib import Path
import subprocess


def run(*args):
    return subprocess.run(args, text=True, capture_output=True, timeout=20)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--project', default='dcic-flix26')
    parser.add_argument('--output', default='docs/network-validation.json')
    args = parser.parse_args()
    compose = ['docker', 'compose', '-p', args.project]

    def inspect(service):
        result = run(*compose, 'ps', '-q', service)
        result.check_returncode()
        container = result.stdout.strip()
        if not container:
            raise RuntimeError(f'{service} debe estar funcionando')
        result = run('docker', 'inspect', container)
        result.check_returncode()
        return json.loads(result.stdout)[0]

    frontend, mongo = inspect('frontend'), inspect('mongo')
    frontend_networks = set(frontend['NetworkSettings']['Networks'])
    mongo_networks = mongo['NetworkSettings']['Networks']
    assert not frontend_networks.intersection(mongo_networks), 'Frontend y Mongo comparten red'
    addresses = [str(ipaddress.ip_address(n['IPAddress'])) for n in mongo_networks.values() if n['IPAddress']]
    assert addresses, 'Mongo no tiene dirección'
    for network in mongo_networks:
        metadata = json.loads(run('docker', 'network', 'inspect', network).stdout)[0]
        assert metadata['Internal'], f'Mongo está conectado a una red no interna: {network}'
    dns = run(*compose, 'exec', '-T', 'frontend', 'nslookup', 'mongo')
    assert dns.returncode != 0, 'El frontend resuelve mongo'
    probes = []
    for address in addresses:
        probe = run(*compose, 'exec', '-T', 'frontend', 'nc', '-z', '-v', '-w', '2', address, '27017')
        assert probe.returncode != 0, f'Frontend puede conectarse a Mongo por {address}'
        probes.append({'address': address, 'connected': False})
    control = run(*compose, 'exec', '-T', 'frontend', 'nc', '-z', '-v', '-w', '2', 'api', '3000')
    assert control.returncode == 0, 'Control positivo falló: frontend debe llegar a API'
    # Mongo must have no published ports in the running container or Compose config.
    published = {k: v for k, v in mongo['NetworkSettings']['Ports'].items() if v}
    assert not published, 'El contenedor Mongo todavía publica puertos: aplicar Compose actualizado'
    config = run(*compose, 'config', '--format', 'json')
    config.check_returncode()
    assert not json.loads(config.stdout)['services']['mongo'].get('ports'), 'Compose publica Mongo'
    report = {'checkedAt': datetime.now(timezone.utc).isoformat(), 'project': args.project,
              'frontendNetworks': sorted(frontend_networks), 'mongoNetworks': sorted(mongo_networks),
              'dnsMongoResolved': False, 'tcpMongoChecks': probes, 'apiControlConnected': True,
              'runningPublishedPorts': published,
              'note': 'Mongo has no published ports.'}
    Path(args.output).parent.mkdir(parents=True, exist_ok=True)
    Path(args.output).write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
