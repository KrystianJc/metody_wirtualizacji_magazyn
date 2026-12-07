# Magazyn

Aplikacja do przeglądania produktów w magazynie, dodawania ich oraz pobierania ze stanu.

## Uruchomienie

Wymagany jest Docker z Docker Compose. Usługi uruchomisz z katalogu projektu:

```bash
docker compose up -d --build
```

Aplikacja jest dostępna pod adresem `http://localhost:8080`, Grafana pod `http://localhost:3001`, a Prometheus pod `http://localhost:9090`. Domyślne konto Grafany to `admin`; hasło jest ustawiane zmienną `GRAFANA_PASSWORD` z pliku `.env` (domyślnie `magazyn_dev`). Dashboard „Magazyn – backend” oraz źródła danych są provisionowane automatycznie.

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

| Metoda i ścieżka | Dane wejściowe | Odpowiedź |
|---|---|---|
| `GET /health` | Brak | `200` — `{ "status": "ok" }`; `503` — brak połączenia z bazą |
| `GET /metrics` | Brak | `200` — metryki w formacie tekstowym Prometheusa |
| `GET /api/products` | Brak | `200` — lista produktów posortowana według ID |
| `GET /api/products/:id` | ID w ścieżce URL | `200` — produkt; `400` — nieprawidłowe ID; `404` — brak produktu |
| `POST /api/products` | Obiekt nowego produktu bez `id`; opcjonalny nagłówek `X-User` | `201` — dodany produkt; `400` — nieprawidłowe dane |
| `PATCH /api/products/:id/stock` | `{ "amount": 2 }` — liczba sztuk do pobrania; opcjonalny nagłówek `X-User` | `200` — produkt ze zmienionym stanem; `400` — nieprawidłowe ID lub ilość; `404` — brak produktu; `409` — za mały stan |
| `GET /api/products/:id/movements` | ID w ścieżce URL | `200` — historia zdarzeń produktu (najnowsze pierwsze), `[]` gdy brak; `400` — nieprawidłowe ID |
| `GET /api/products/:id/history` | ID w ścieżce URL | `200` — historia zmian produktu z osobą i stanem przed/po, `[]` gdy brak; `400` — nieprawidłowe ID |
| `GET /api/stock-movements` | Brak | `200` — historia wszystkich zdarzeń (najnowsze pierwsze), również usuniętych produktów |
| `GET /api/alerts` | Brak | `200` — alerty niskiego stanu (otwarte przed rozwiązanymi) |
| `DELETE /api/products/:id` | Opcjonalny nagłówek `X-User` | `204` — produkt usunięty; `400` — nieprawidłowe ID; `404` — brak produktu |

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

Serwis `tests` ma profil `test`, więc nie startuje przy zwykłym `docker compose up`. Działa w kontenerze `node:24-alpine` w sieci `magazyn` i łączy się z backendem pod adresem `http://backend:3000`. Przed testami Compose sam uruchamia bazę i backend i czeka, aż będą zdrowe. Po zmianach w kodzie backendu należy najpierw przebudować obraz: `docker compose up -d --build`.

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

## Walidacja lokalizacji

Formularz frontendowy sprawdza, czy wskazane miejsce (sekcja, regał, półka i pozycja) jest już zajęte. Backend nie sprawdza unikalności lokalizacji.
