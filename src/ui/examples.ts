import type { ErrorCode } from "../trace/trace";

export type Example = {
  id: string;
  title: string;
  code: string;
  /** Erreur d'exécution attendue (sert aux tests et au tutoriel). */
  expectedError?: ErrorCode;
};

export const EXAMPLES: Example[] = [
  {
    id: "echange",
    title: "Pointeurs : échanger deux variables",
    code: `#include <stdio.h>

void echange(int *x, int *y) {
    int tmp = *x;
    *x = *y;
    *y = tmp;
}

int main() {
    int a = 1;
    int b = 2;
    echange(&a, &b);
    printf("a=%d b=%d\\n", a, b);
    return 0;
}
`,
  },
  {
    id: "erreur-null",
    title: "Erreur : pointeur NULL",
    expectedError: "NULL_DEREFERENCE",
    code: `int main() {
    int *p = NULL;
    *p = 5;
    return 0;
}
`,
  },
  {
    id: "bonjour",
    title: "Bonjour, monde",
    code: `#include <stdio.h>

int main() {
    printf("Bonjour, monde !\\n");
    return 0;
}
`,
  },
  {
    id: "somme",
    title: "Boucle for : somme de 1 à 5",
    code: `#include <stdio.h>

int main() {
    int somme = 0;
    for (int i = 1; i <= 5; i++) {
        somme += i;
    }
    printf("Somme = %d\\n", somme);
    return 0;
}
`,
  },
  {
    id: "fonction",
    title: "Une fonction et son appel",
    code: `#include <stdio.h>

int double_it(int n) {
    return n * 2;
}

int main() {
    int r = double_it(4);
    printf("%d\\n", r);
    return 0;
}
`,
  },
  {
    id: "factorielle",
    title: "Récursivité : factorielle",
    code: `#include <stdio.h>

int fact(int n) {
    if (n <= 1) {
        return 1;
    }
    return n * fact(n - 1);
}

int main() {
    printf("fact(4) = %d\\n", fact(4));
    return 0;
}
`,
  },
  {
    id: "passage-valeur",
    title: "Passage par valeur",
    code: `#include <stdio.h>

void tente(int x) {
    x = 99;
}

int main() {
    int a = 1;
    tente(a);
    printf("a vaut toujours %d\\n", a);
    return 0;
}
`,
  },
  {
    id: "erreur-division",
    title: "Erreur : division par zéro",
    expectedError: "DIVISION_BY_ZERO",
    code: `int main() {
    int a = 0;
    int b = 10 / a;
    return b;
}
`,
  },
  {
    id: "erreur-init",
    title: "Erreur : variable non initialisée",
    expectedError: "UNINITIALIZED_READ",
    code: `int main() {
    int x;
    int y = x + 1;
    return y;
}
`,
  },
  {
    id: "erreur-recursion",
    title: "Erreur : récursion sans fin",
    expectedError: "STACK_OVERFLOW",
    code: `int boucle(int n) {
    return boucle(n + 1);
}

int main() {
    return boucle(0);
}
`,
  },
];