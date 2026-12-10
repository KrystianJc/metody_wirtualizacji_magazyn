# Magazyn

Aplikacja do przeglądania produktów w magazynie, dodawania ich oraz pobierania ze stanu.

## Architektura

Aplikacja składa się z frontendu Angular, backendu HTTP w Node.js/Express oraz usług przechowujących dane i wspierających monitoring. W środowisku Docker Compose usługi komunikują się w prywatnej sieci `magazyn`.

```mermaid
flowchart LR
    U[Przeglądarka] -->|HTTP :8080| F[Frontend Angular<br/>Nginx]
    F -->|/api| B[Backend Node.js / Express<br/>:3000]
    B -->|SQL| DB[(PostgreSQL<br/>produkty i historia)]
    B -->|cache listy produktów| R[(Redis)]
    P[Prometheus<br/>:9090] -->|scrape /metrics| B
    G[Grafana<br/>:3001] -->|dashboard i źródła danych| P
    G -->|źródło PostgreSQL| DB
```

Frontend jest serwowany przez Nginx na porcie `8080`; Nginx przekazuje żądania API do backendu. Backend udostępnia REST API, sprawdza stan połączenia z bazą przez `/health` i zbiera metryki Prometheusa pod `/metrics`. PostgreSQL przechowuje produkty, zdarzenia magazynowe, historię zmian i alerty. Redis przyspiesza `GET /api/products` przez 30-sekundowy cache; jeśli Redis jest niedostępny, backend obsługuje żądania bez cache.

Prometheus odpytuje backend o metryki, a Grafana udostępnia dashboard i ma PostgreSQL jako źródło danych. Testy API uruchamiane są osobnym, profilowanym serwisem Compose i komunikują się bezpośrednio z backendem. W Kubernetesie te same główne komponenty są uruchamiane jako osobne zasoby opisane w `k8s/`.

## Uruchomienie

Wymagany jest Docker z Docker Compose. Usługi uruchomisz z katalogu projektu:

```bash
docker compose up -d --build
```

Aplikacja jest dostępna pod adresem `http://localhost:8080`, Grafana pod `http://localhost:3001`, a Prometheus pod `http://localhost:9090`. Domyślne konto Grafany to `admin`; hasło jest ustawiane zmienną `GRAFANA_PASSWORD` z pliku `.env` (domyślnie `magazyn_dev`). Dashboard „Magazyn – backend” oraz źródła danych są provisionowane automatycznie.

Aby ustawić własne hasła lub nazwę bazy, skopiuj `.env.example` do `.env` i zmień wartości w nowym pliku. Bez `.env` Compose użyje wartości domyślnych.

## Lokalny build frontendu

Do lokalnego zbudowania frontendu wymagany jest Node.js 24. Wykonaj polecenia w katalogu `frontend/`:

```bash
npm ci
npm run build
```

Gotowe pliki produkcyjne znajdziesz w `frontend/dist/frontend/browser/`. Backend nie wymaga osobnego kroku kompilacji; jego obraz Docker uruchamia aplikację bezpośrednio przez Node.js.

## Lokalny serwer developerski frontendu

Najpierw uruchom backend wraz z bazą i Redisem z katalogu projektu:

```bash
docker compose up -d --build backend
```

Następnie w drugim terminalu uruchom frontend:

```bash
cd frontend
npm ci
npm start
```

Frontend developerski będzie dostępny pod `http://localhost:4200`. Konfiguracja `frontend/proxy.conf.json` przekazuje żądania `/api` do backendu na porcie `3000`.

## Cache Redis

Docker Compose uruchamia Redis jako wewnętrzną usługę; port Redis nie jest wystawiony na hoście. Backend używa go do cache’owania odpowiedzi `GET /api/products` przez 30 sekund. Przy braku wpisu pobiera dane z PostgreSQL i zapisuje je w Redisie. Po udanym dodaniu produktu, pobraniu zapasu albo usunięciu produktu wpis cache jest unieważniany.

Jeśli Redis jest niedostępny, backend pomija cache i nadal obsługuje żądania przez PostgreSQL. Redis jest uruchamiany zarówno przez Docker Compose, jak i manifesty Kubernetes.

Skrypt `db/init.sql` tworzy schemat i przykładowe dane tylko przy pierwszym uruchomieniu PostgreSQL, gdy wolumen `db_data` jest pusty. Aby rozpocząć od czystej instalacji, wykonaj `docker compose down -v`, a potem ponownie `docker compose up -d --build`. Usunie to wszystkie wolumeny Compose, w tym dane PostgreSQL, Grafany i Prometheusa.

## Format wymiany danych

Backend udostępnia API HTTP. Dane wejściowe i odpowiedzi API są przesyłane w formacie JSON. Przy żądaniach z treścią (`POST`, `PATCH`) należy wysłać nagłówek `Content-Type: application/json`.

Produkt jest reprezentowany przez obiekt:

```json
{
	"id": 1,
	"name": "Wiertarka Bosch",
	"category": "Elektronarzędzia",
	"amount": 15,
	"initial_amount": 15,
	"section": 2,
	"rack": 4,
	"shelf": 3,
	"placement": 10
}
```

Pola `id`, `amount`, `initial_amount`, `section`, `rack`, `shelf` i `placement` są liczbami całkowitymi. `id` jest nadawane przez bazę. `initial_amount` zapisuje ilość podaną przy tworzeniu produktu i służy do obliczenia progu niskiego stanu. Ilość i wartości lokalizacji muszą być nieujemne. `name` i `category` są niepustymi tekstami.

Zdarzenie magazynowe jest reprezentowane przez obiekt:

```json
{
	"id": 5,
	"product_id": 1,
	"product_name": "Wiertarka Bosch",
	"event_type": "stock_withdrawn",
	"amount": 4,
	"changed_by": "Jan Kowalski",
	"created_at": "2026-11-10T11:45:12.456Z"
}
```

`id` i `created_at` nadaje baza. `event_type` może mieć wartość `product_added`, `stock_withdrawn` lub `product_deleted`. `amount` oznacza początkowy stan przy dodaniu, pobraną ilość przy pobraniu albo stan pozostały przy usunięciu.

## Endpointy API

| Metoda i ścieżka                  | Dane wejściowe                                                             | Odpowiedź                                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                     | Brak                                                                       | `200` — `{ "status": "ok" }`; `503` — brak połączenia z bazą                                                          |
| `GET /metrics`                    | Brak                                                                       | `200` — metryki w formacie tekstowym Prometheusa                                                                      |
| `GET /api/products`               | Brak                                                                       | `200` — lista produktów posortowana według ID                                                                         |
| `GET /api/products/:id`           | ID w ścieżce URL                                                           | `200` — produkt; `400` — nieprawidłowe ID; `404` — brak produktu                                                      |
| `POST /api/products`              | Obiekt nowego produktu bez `id`; opcjonalny nagłówek `X-User`              | `201` — dodany produkt; `400` — nieprawidłowe dane                                                                    |
| `PATCH /api/products/:id/stock`   | `{ "amount": 2 }` — liczba sztuk do pobrania; opcjonalny nagłówek `X-User` | `200` — produkt ze zmienionym stanem; `400` — nieprawidłowe ID lub ilość; `404` — brak produktu; `409` — za mały stan |
| `GET /api/products/:id/movements` | ID w ścieżce URL                                                           | `200` — historia zdarzeń produktu (najnowsze pierwsze), `[]` gdy brak; `400` — nieprawidłowe ID                       |
| `GET /api/products/:id/history`   | ID w ścieżce URL                                                           | `200` — historia zmian produktu z osobą i stanem przed/po, `[]` gdy brak; `400` — nieprawidłowe ID                    |
| `GET /api/stock-movements`        | Brak                                                                       | `200` — historia wszystkich zdarzeń (najnowsze pierwsze), również usuniętych produktów                                |
| `GET /api/alerts`                 | Brak                                                                       | `200` — alerty niskiego stanu (otwarte przed rozwiązanymi)                                                            |
| `DELETE /api/products/:id`        | Opcjonalny nagłówek `X-User`                                               | `204` — produkt usunięty; `400` — nieprawidłowe ID; `404` — brak produktu                                             |

Pole `changed_by` w zdarzeniach historii wskazuje etykietę osoby przekazaną przez klienta w nagłówku HTTP `X-User`. Backend usuwa białe znaki z początku i końca wartości, a następnie zapisuje najwyżej 100 pierwszych znaków. Nagłówek jest opcjonalny: gdy go brakuje albo po usunięciu białych znaków jest pusty, `changed_by` przyjmuje wartość `"unknown"`. Jest to wyłącznie informacyjna etykieta — API nie uwierzytelnia jej ani nie sprawdza, kto wysłał żądanie. Klient powinien wysyłać ten nagłówek przy dodawaniu produktu, pobieraniu zapasu i usuwaniu produktu.

Błędy API zwracające treść mają format JSON:

```json
{
	"error": "Product not found"
}
```

### Dodawanie produktu

`POST /api/products` przyjmuje obiekt bez pola `id`. Autora można przekazać w nagłówku `X-User`:

```json
{
	"name": "Wiertarka Bosch",
	"category": "Elektronarzędzia",
	"amount": 15,
	"section": 2,
	"rack": 4,
	"shelf": 3,
	"placement": 10
}
```

Po poprawnym dodaniu zwraca kod `201` i kompletny obiekt produktu, razem z nadanym `id`. Dodanie jest rejestrowane w `stock_movements` jako `product_added`.

### Pobieranie części zapasu

`PATCH /api/products/:id/stock` zmniejsza stan produktu o liczbę sztuk podaną w polu `amount`. Przykładowe żądanie dla produktu o ID `1`:

```http
PATCH /api/products/1/stock
Content-Type: application/json
```

```json
{
	"amount": 2
}
```

Ilość musi być dodatnią liczbą całkowitą, a stan magazynowy musi wystarczać na pobranie. Każde udane pobranie jest zapisywane jako osobny wpis `stock_withdrawn`. Nieudane pobrania (`404`, `409`) nie są zapisywane. Zmiana stanu i wpis historii są wykonywane w jednej transakcji.

### Historia magazynu

`GET /api/products/:id/movements` zwraca zdarzenia produktu, od najnowszego. Każdy wpis zawiera `changed_by`. `GET /api/products/:id/history` udostępnia szczegółową historię zmian produktu z autorem oraz stanem przed i po zmianie. `GET /api/stock-movements` zwraca wszystkie zdarzenia, które wyświetla podstrona historii, również z polem `changed_by`.

Dodanie produktu, każde udane pobranie i usunięcie produktu tworzą osobny wpis. Przy usunięciu zapisywana jest ilość pozostała w magazynie. Wpisy pozostają po usunięciu produktu: `product_id` jest ustawiane na `null`, a zapisana nazwa produktu pozostaje w historii.

### Alerty niskiego stanu

Przy tworzeniu produktu jego ilość początkowa jest zapisywana w `initial_amount`. Próg alertu wynosi 10% tej ilości, zaokrąglone w dół do pełnej sztuki. Po udanym pobraniu backend sprawdza stan w tej samej transakcji co aktualizację produktu. Gdy stan spadnie do progu lub niżej, tworzony jest alert `low_stock`. Dla jednego produktu istnieje najwyżej jeden otwarty alert tego typu; kolejne pobrania aktualizują jego bieżący stan. Aktualne API nie obsługuje przyjęcia/uzupełnienia zapasu, więc otwarty alert pozostaje otwarty do usunięcia produktu.

`GET /api/alerts` zwraca alerty otwarte i rozwiązane wraz z nazwą produktu, bieżącym stanem, progiem oraz datami utworzenia i rozwiązania. Grafana łączy się bezpośrednio z PostgreSQL i pokazuje liczbę otwartych alertów oraz ich listę na dashboardzie. Usunięcie produktu rozwiązuje jego otwarty alert, zachowując wpis w historii alertów.

### Usuwanie produktu

`DELETE /api/products/:id` usuwa cały produkt i zapisuje zdarzenie `product_deleted`. Przy sukcesie zwraca `204 No Content`, czyli odpowiedź bez treści. Usunięcie jest twarde: `GET /api/products/:id` zwraca potem `404`, a wpisy historii pozostają dostępne przez `GET /api/stock-movements`.

## Testy

Testy automatyczne API znajdują się w `tests/api.test.js` i korzystają z wbudowanego w Node.js modułu `node:test` (bez dodatkowych zależności). Uruchamia je jedno polecenie z katalogu projektu:

```bash
docker compose run --rm tests
```

Serwis `tests` ma profil `test`, więc nie startuje przy zwykłym `docker compose up`. Działa w kontenerze `node:24-alpine` w sieci `magazyn` i łączy się z backendem pod adresem `http://backend:3000`. Przed testami Compose uruchamia bazę, Redis i backend oraz czeka, aż będą zdrowe. Po zmianach w kodzie backendu należy najpierw przebudować obraz: `docker compose up -d --build`.

Oczekiwany wynik:

```
ℹ tests 25
ℹ pass 25
ℹ fail 0
```

Zakres testów:

- każdy endpoint API — poprawna odpowiedź oraz przypadki błędów (`400`, `404`, `409`),
- zmiana od klienta — testy z przedrostkiem `Client change:` sprawdzają, że nagłówek `X-User` zapisuje się w historii jako `changed_by`, a przy braku nagłówka jako `unknown`.

Testy tworzą własne produkty testowe i usuwają je po zakończeniu, więc przykładowe dane z `db/init.sql` pozostają bez zmian. Wpisy w historii (`stock_movements`, `product_history`) zostają, ponieważ historia zmian jest z założenia trwała.

Nieprzetestowany automatycznie jest przypadek `GET /health` → `503`, ponieważ wymaga wyłączenia bazy w trakcie testów. Można go sprawdzić ręcznie:

```bash
docker compose stop db
curl http://localhost:3000/health   # 503 {"error":"Database unreachable"}  (Windows: curl.exe)
docker compose start db
```

Testy jednostkowe frontendu korzystają z Vitest. Uruchom je z katalogu `frontend/`:

```bash
npm ci
npm test -- --watch=false
```

## Walidacja lokalizacji

Formularz frontendowy sprawdza, czy wskazane miejsce (sekcja, regał, półka i pozycja) jest już zajęte. Backend nie sprawdza unikalności lokalizacji.

## Kubernetes

Aplikację można też wdrożyć w Kubernetesie. Manifesty znajdują się w katalogu `k8s/`. Wymagany jest Docker Desktop z włączonym Kubernetesem (Settings → Kubernetes → Enable Kubernetes, typ klastra kubeadm). Działanie klastra sprawdzisz poleceniem `kubectl get nodes` (status `Ready`).

| Plik                        | Zawartość                                                   |
| --------------------------- | ----------------------------------------------------------- |
| `00-namespace.yaml`         | namespace `magazyn` dla wszystkich zasobów                  |
| `01-db-secret.yaml`         | hasło do bazy (Secret)                                      |
| `02-db-init.yaml`           | `db/init.sql` jako ConfigMap                                |
| `03-prometheus-config.yaml` | `prometheus/prometheus.yml` jako ConfigMap                  |
| `04-grafana-config.yaml`    | provisioning i dashboard Grafany jako ConfigMap             |
| `05-grafana-secret.yaml`    | hasło administratora Grafany (Secret)                       |
| `10-db.yaml`                | PostgreSQL: PersistentVolumeClaim, Deployment, Service `db` |
| `15-redis.yaml`             | Redis: Deployment i wewnętrzny Service `redis`               |
| `20-backend.yaml`           | backend: Deployment, Service `backend`                      |
| `30-frontend.yaml`          | frontend: Deployment, Service NodePort `30080`              |
| `40-prometheus.yaml`        | Prometheus: Deployment, Service NodePort `30090`            |
| `50-grafana.yaml`           | Grafana: Deployment, Service NodePort `30001`               |
| `tests/`                    | testy API jako Job (ConfigMap z `tests/api.test.js` i Job)  |

Pliki są numerowane, ponieważ `kubectl apply -f k8s/` stosuje je w kolejności alfabetycznej, a namespace musi powstać jako pierwszy. Katalog `tests/` nie jest stosowany przy wdrożeniu (kubectl nie wchodzi do podkatalogów), więc testy uruchamia się osobno — jest to odpowiednik profilu `test` w Compose.

Różnice względem Docker Compose:

- Obrazy backendu i frontendu buduje się ręcznie (`docker build`). Manifesty używają ich lokalnie (`imagePullPolicy: Never`), bez rejestru obrazów.
- Redis działa jako pojedynczy Pod bez trwałego wolumenu. Po restarcie wpisy cache znikają i są odtwarzane z PostgreSQL przy kolejnym żądaniu `GET /api/products`.
- Nie ma `depends_on`. Backend kończy działanie, gdy baza jest niedostępna, a Kubernetes restartuje go, dopóki połączenie się nie uda. Gotowość Podów sprawdzają `readinessProbe`.
- Hasła są przechowywane w Secretach, z tymi samymi wartościami deweloperskimi co domyślne w Compose (`magazyn_dev`). Secret koduje wartości w base64, ale ich nie szyfruje.
- Dane bazy przetrwają restart Poda dzięki PersistentVolumeClaim. Prometheus i Grafana nie mają wolumenów: zebrane metryki i zmiany wprowadzone w interfejsie Grafany znikają po restarcie Poda, a dashboard i źródła danych wczytują się ponownie z ConfigMapy.
- Pliki `02`, `03`, `04` i `tests/configmap.yaml` są kopiami plików z repozytorium. Po zmianie oryginału trzeba je wygenerować ponownie (polecenia w nagłówkach plików i w ściądze poniżej).
- Backend ma jedną replikę, ponieważ Prometheus pobiera metryki przez Service — przy kilku replikach każde pobranie trafiałoby do innego Poda z osobnymi licznikami.

## Ściąga poleceń

### Docker Compose

| Cel                               | Polecenie                                                      |
| --------------------------------- | -------------------------------------------------------------- |
| Uruchomienie z budowaniem obrazów | `docker compose up -d --build`                                 |
| Stan kontenerów                   | `docker compose ps`                                            |
| Logi backendu                     | `docker compose logs backend`                                  |
| Testy                             | `docker compose run --rm tests`                                |
| Zatrzymanie                       | `docker compose down`                                          |
| Czysta instalacja (usuwa dane)    | `docker compose down -v`, potem `docker compose up -d --build` |

Adresy: aplikacja `http://localhost:8080`, API `http://localhost:3000`, Prometheus `http://localhost:9090`, Grafana `http://localhost:3001` (`admin` / `magazyn_dev`).

### Kubernetes

Wdrożenie od zera:

```bash
docker build -t magazyn-backend:1.0 ./backend
docker build -t magazyn-frontend:1.0 ./frontend
kubectl apply -f k8s/
kubectl get pods,svc -n magazyn
```

Testy:

```bash
kubectl apply -f k8s/tests/
kubectl logs -n magazyn job/api-tests -f
kubectl get jobs -n magazyn
```

Zakończony Job zostaje w klastrze razem z logami, a ponowne `apply` zwraca `unchanged` i nie uruchamia testów. Przed kolejnym uruchomieniem trzeba usunąć poprzedni Job:

```bash
kubectl delete job api-tests -n magazyn
kubectl apply -f k8s/tests/
```

Po zmianie kodu backendu lub frontendu (przebudowanie obrazu i restart Poda):

```bash
docker build -t magazyn-backend:1.0 ./backend
kubectl rollout restart deployment/backend -n magazyn
```

Po zmianie plików, z których powstały ConfigMapy (na Windowsie w PowerShellu polecenie z `>` należy objąć `cmd /c "..."`):

```bash
# db/init.sql — wykonuje się tylko na pustej bazie, więc potrzebne jest wdrożenie od zera
kubectl create configmap db-init --from-file=init.sql=db/init.sql -n magazyn --dry-run=client -o yaml > k8s/02-db-init.yaml

# prometheus/prometheus.yml
kubectl create configmap prometheus-config --from-file=prometheus.yml=prometheus/prometheus.yml -n magazyn --dry-run=client -o yaml > k8s/03-prometheus-config.yaml
kubectl apply -f k8s/03-prometheus-config.yaml
kubectl rollout restart deployment/prometheus -n magazyn

# pliki Grafany
kubectl create configmap grafana-config --from-file=grafana/provisioning/datasources/datasource.yml --from-file=grafana/provisioning/dashboards/dashboards.yml --from-file=grafana/dashboards/magazyn.json -n magazyn --dry-run=client -o yaml > k8s/04-grafana-config.yaml
kubectl apply -f k8s/04-grafana-config.yaml
kubectl rollout restart deployment/grafana -n magazyn

# tests/api.test.js
kubectl create configmap api-tests --from-file=api.test.js=tests/api.test.js -n magazyn --dry-run=client -o yaml > k8s/tests/configmap.yaml
```

Diagnostyka:

```bash
kubectl logs -n magazyn deployment/backend
kubectl describe pod -n magazyn -l app=backend
```

Usunięcie całego wdrożenia razem z danymi bazy:

```bash
kubectl delete namespace magazyn
```

Adresy: aplikacja `http://localhost:30080`, Prometheus `http://localhost:30090`, Grafana `http://localhost:30001` (`admin` / `magazyn_dev`). API backendu nie jest wystawione na zewnątrz — dostęp przez nginx (`http://localhost:30080/api/...`) albo `kubectl port-forward -n magazyn svc/backend 3100:3000`.

## Użycie AI

Część kodu i konfiguracji powstała z pomocą narzędzi AI: Claude (Anthropic) i Codex (OpenAI). Fragmenty wygenerowane lub współtworzone przez AI są oznaczone w kodzie komentarzem `AI-assisted` z nazwą narzędzia, datą i opisem celu.
